// Z80 の実行テストの土台（docs/architecture.md の 6.1）。
//
// Z80-Lens の core をソースのまま使い（要件 REL-03）、SDCC で作った OS のイメージを起動して、
// UART で打って出力を確かめる。Phase 1 は、Z80-Lens の cpm モードのボード（全域 RAM、HostFS は無い）を使う。
//
// 入力待ちの見つけ方: 入力を読む BIOS の関数（bios_console_rx_ready）の入口にブレークポイントを置き、
// そこで止まったときに、受信 FIFO が空で Break も来ていなければ「OS が入力を待っている」と判断する
// （docs/bios.md の BD-03）。

import { readFileSync } from 'node:fs';
import { Board, runBatch } from '@z80-lens/core';
import type { IODevice, ProgramImage } from '@z80-lens/core';
import { parseIntelHex } from '@z80-lens/loader';

const BUILD = new URL('../../build/', import.meta.url);

/** build/ の Intel HEX を読む。OS は 0x0000 から動く。 */
export function loadIhx(name: string): ProgramImage {
  const result = parseIntelHex(readFileSync(new URL(name, BUILD), 'utf8'));
  if (!result.ok) {
    throw new Error(`${name}: ${JSON.stringify(result.error)}`);
  }
  return { segments: result.program.segments, entry: 0x0000 };
}

/** build/ の記号の一覧（.noi）を読む（名前 → 番地）。 */
export function readNoi(name: string): ReadonlyMap<string, number> {
  const symbols = new Map<string, number>();
  for (const line of readFileSync(new URL(name, BUILD), 'utf8').split('\n')) {
    const match = /^DEF (\S+) 0x([0-9A-Fa-f]+)$/.exec(line.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) {
      symbols.set(match[1], Number.parseInt(match[2], 16));
    }
  }
  return symbols;
}

/** OS のスタックの領域（docs/architecture.md の 2.1）。 */
export const KSTACK_START = 0xFC00;
export const KSTACK_END = 0x10000;
/** スタックの使用量を測るために、起動の前に埋めておく値。 */
const STACK_FILL = 0xAA;
/** 1 回に進める T ステート（4 MHz の 1 フレームほど）。 */
const SLICE = 66_000;

export interface MachineOptions {
  /** 起動の前につなぐデバイス（ポートの一覧と、デバイス）。 */
  readonly devices?: readonly (readonly [readonly number[], IODevice])[];
  /** OS を動かし始める前に、ボードに行うこと（先に文字を打っておく、など）。 */
  readonly beforeBoot?: (board: Board) => void;
}

export interface RunResult {
  /** この間に OS が出した文字（そのまま。改行は CR LF）。 */
  readonly text: string;
  /** 入力待ち（または停止）に着くまでの T ステート。 */
  readonly tStates: number;
  /** CPU が HALT で止まった。 */
  readonly halted: boolean;
}

export class LrexMachine {
  readonly board = new Board({ mode: 'cpm' });
  readonly symbols = readNoi('lrexos.noi');
  /** 起動から今までに OS が出した文字。 */
  output = '';
  /** 起動から、最初の入力待ちまで。 */
  readonly boot: RunResult;

  private readonly waitAddress: number;

  constructor(options: MachineOptions = {}) {
    this.waitAddress = this.symbol('_bios_console_rx_ready');
    this.board.history.setRecording(false);
    for (const [ports, device] of options.devices ?? []) {
      this.board.io.attach(ports, device);
    }
    this.board.loadProgram(loadIhx('lrexos.ihx'));
    this.board.memory.load(KSTACK_START, new Array<number>(KSTACK_END - KSTACK_START).fill(STACK_FILL));
    options.beforeBoot?.(this.board);
    this.boot = this.run();
  }

  symbol(name: string): number {
    const value = this.symbols.get(name);
    if (value === undefined) {
      throw new Error(`${name} is not in lrexos.noi`);
    }
    return value;
  }

  /** OS が入力を待つか、CPU が止まるまで動かす。 */
  run(limit = 200_000_000): RunResult {
    const breakpoints = new Set([this.waitAddress]);
    let text = '';
    let tStates = 0;
    let first = true;
    while (tStates < limit) {
      const summary = runBatch(this.board, { maxTStates: SLICE, breakpoints, ignoreBreakpointAtStart: first });
      first = false;
      tStates += summary.tStates;
      text += String.fromCharCode(...this.board.uart.takeOutput());
      if (summary.stopReason === 'halted' || summary.stopReason === 'waiting') {
        this.output += text;
        return { text, tStates, halted: true };
      }
      if (this.board.cpu.pc === this.waitAddress) {
        const uart = this.board.uart.getState();
        if (uart.rxCount === 0 && !uart.breakDetected) {
          this.output += text;
          return { text, tStates, halted: false };
        }
        first = true; // 読むものがある: この入口は飛ばして、読ませる
      }
    }
    throw new Error(`OS did not wait for input; output so far: ${JSON.stringify(text)}`);
  }

  /** 文字を打って、次の入力待ちまで動かす。出力は、改行を LF にそろえて返す。 */
  type(text: string): string {
    this.board.uart.receive(Array.from(text, (c) => c.charCodeAt(0)));
    return lf(this.run().text);
  }

  /** 1 行を打つ（終わりは CR）。エコーを含む出力を、改行を LF にそろえて返す。 */
  line(text: string): string {
    return this.type(`${text}\r`);
  }

  /** Ctrl-C（UART の Break）を送って、次の入力待ちまで動かす。 */
  sendBreak(): string {
    this.board.uart.sendBreak();
    return lf(this.run().text);
  }

  /**
   * スタックの、今使っていない部分（SP より下）を埋め直す。この後の stackUsed は、ここから後の動きで
   * いちばん深くなったところを返す。whole なら、領域の全体を埋める（OS がスタックを初めから使い直す場面の前に使う）。
   * OS が入力を待って止まっているときに呼ぶ（割り込みは無いので、SP より下に生きている値は無い）。
   */
  refillStack(whole = false): void {
    const end = whole ? KSTACK_END : this.board.cpu.getState().SP;
    if (end < KSTACK_START || end > KSTACK_END) {
      throw new Error(`SP is outside the OS stack: 0x${end.toString(16)}`);
    }
    this.board.memory.load(KSTACK_START, new Array<number>(end - KSTACK_START).fill(STACK_FILL));
  }

  /**
   * OS のスタックの使用量（バイト）。埋めた値が書き換わった、いちばん下の番地から測る。
   * いちばん深いところに積まれた値が、たまたま埋めた値（0xAA）と同じだと、その分だけ小さく出る。
   */
  stackUsed(): number {
    for (let address = KSTACK_START; address < KSTACK_END; address++) {
      if (this.board.memory.peek(address) !== STACK_FILL) {
        return KSTACK_END - address;
      }
    }
    return 0;
  }
}

/** 改行を LF にそろえる。 */
export function lf(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

/** 版の文字列（VERSION ファイル）。 */
export const VERSION = readFileSync(new URL('../../VERSION', import.meta.url), 'utf8').trim();
/** 起動直後のプロンプト（要件 BOOT-03）。 */
export const PROMPT = 'lrex:/$ ';

/** 起動の表示から、最初のプロンプトまで（docs/architecture.md の 3.7）。改行は LF。 */
export function banner(storage: string): string {
  return [
    `LrexOS v${VERSION}`,
    'Copyright (c) 2026 rex0220',
    'Licensed under the MIT License.',
    '',
    'Platform : Z80-Lens',
    'CPU      : Z80',
    'Memory   : 64 KiB',
    `Storage  : ${storage}`,
    '',
    PROMPT,
  ].join('\n');
}

/** HostFS のポート（docs/hostfs-protocol.md の 2 章）。 */
export const HOSTFS_PORTS: readonly number[] = Array.from({ length: 16 }, (_, index) => 0x40 + index);

/** 接続の手順（RESET・GET_VERSION）にだけ答える、試験用の HostFS。 */
export class VersionOnlyHostFs implements IODevice {
  readonly commands: number[] = [];
  private status = 0x00;
  private argument = 0;

  constructor(private readonly version: number) {}

  read(port: number): number {
    switch (port) {
      case 0x40:
        return this.status;
      case 0x46:
        return this.argument & 0xFF;
      case 0x47:
        return (this.argument >> 8) & 0xFF;
      default:
        return 0x00;
    }
  }

  write(port: number, value: number): void {
    if (port !== 0x40) {
      return;
    }
    this.commands.push(value);
    this.status = 0x00;
    this.argument = value === 0x02 ? this.version : 0;
  }
}
