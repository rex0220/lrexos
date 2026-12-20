// Z80 の実行テストの土台（docs/architecture.md の 6.1）。
//
// Z80-Lens の core をソースのまま使い（要件 REL-03）、SDCC で作った OS のイメージを起動して、
// UART で打って出力を確かめる。Phase 2 からは、Z80-Lens の lrexos モードのボード（全域 RAM、ポートは固定）に、
// 本物の HostFS（Z80-Lens の src/hostfs）をつなぐ。試験用のデバイスを使うときだけ、cpm モードのボードを使う
// （lrexos モードのボードには、デバイスを取り付けられない）。
//
// 入力待ちの見つけ方: 入力を読む BIOS の関数（bios_console_rx_ready）の入口にブレークポイントを置き、
// そこで止まったときに、受信 FIFO が空で Break も来ていなければ「OS が入力を待っている」と判断する
// （docs/bios.md の BD-03）。
//
// スタックの使用量（docs/architecture.md の AD-03）は、2 つの測り方を持つ: 1 命令ずつ進めて記録した SP の
// 最小値（trackStack を指定したとき）と、埋めた値（0xAA）が書き換わった、いちばん下の番地。

import { readFileSync } from 'node:fs';
import { Board, runBatch } from '@z80-lens/core';
import type { IODevice, ProgramImage } from '@z80-lens/core';
import { createHostFs, LREXOS_RESERVED_DIRECTORIES } from '@z80-lens/hostfs';
import type { HostFs } from '@z80-lens/hostfs';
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
/** OS の変数の領域の始まり。SP がここからスタックの領域の手前までにあれば、スタックのあふれ。 */
const KDATA_START = 0xF000;
/** スタックの使用量を測るために、起動の前に埋めておく値。 */
const STACK_FILL = 0xAA;
/** 1 回に進める T ステート（4 MHz の 1 フレームほど）。 */
const SLICE = 66_000;

/** 空の /dev だけを持つ FS イメージ（LrexOS の初期 FS の、いちばん小さい形。docs/hostfs-protocol.md の 9 章）。 */
export const MINIMAL_FS_IMAGE = '{"format":"lrexos-fs","version":1,"entries":[{"path":"/dev","type":"dir"}]}';

/**
 * 本物の HostFS（予約のディレクトリは /dev）に、FS イメージを読み込んだもの。まだ、ボードにつないでいない。
 * HostFS は予約のディレクトリを自分では作らないので、イメージに空の /dev が要る。
 */
export function hostFsWith(image: string = MINIMAL_FS_IMAGE): HostFs {
  const fs = createHostFs({ reservedDirectories: LREXOS_RESERVED_DIRECTORIES });
  const result = fs.importImage(new TextEncoder().encode(image));
  if (!result.ok) {
    throw new Error(`the FS image was rejected: ${JSON.stringify(result.error)}`);
  }
  return fs;
}

export interface MachineOptions {
  /**
   * ボードの HostFS（lrexos モード）。省くと、hostFsWith() の HostFS をつなぐ。
   * 'none' は、HostFS をつながない（0x40〜0x4F を読むと 0xFF）。
   */
  readonly hostFs?: HostFs | 'none';
  /**
   * 起動の前につなぐ試験用のデバイス（ポートの一覧と、デバイス）。指定すると、cpm モードのボードを使う
   * （lrexos モードのボードはポートが固定で、取り付けられない）。hostFs と一緒には指定できない。
   */
  readonly devices?: readonly (readonly [readonly number[], IODevice])[];
  /** OS を動かし始める前に、ボードに行うこと（先に文字を打っておく、など）。 */
  readonly beforeBoot?: (board: Board) => void;
  /** 1 命令ずつ進めて、SP を記録する（スタックの測定に使う。遅い）。 */
  readonly trackStack?: boolean;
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
  readonly board: Board;
  /** ボードにつないだ HostFS（ホスト側の入口で、中身を見たり変えたりする）。HostFS の無いボードでは undefined。 */
  readonly fs: HostFs | undefined;
  readonly symbols = readNoi('lrexos.noi');
  /** 起動から今までに OS が出した文字。 */
  output = '';
  /** 起動から、最初の入力待ちまで。 */
  readonly boot: RunResult;

  /**
   * SP が OS の変数とスタックの領域の外（0x0001〜0xEFFF。0 ページ、アプリの領域、OS のコードの領域）に
   * あった命令の数（trackStack のとき）。
   */
  spOutside = 0;

  private readonly waitAddress: number;
  private readonly trackStack: boolean;
  /** 命令の後の SP から出した、スタックの深さの最大（trackStack のとき）。 */
  private deepestBySp = 0;

  constructor(options: MachineOptions = {}) {
    this.trackStack = options.trackStack === true;
    this.waitAddress = this.symbol('_bios_console_rx_ready');
    if (options.devices !== undefined) {
      if (options.hostFs !== undefined) {
        throw new Error('devices (a cpm board) and hostFs (a lrexos board) cannot be used together');
      }
      this.board = new Board({ mode: 'cpm' });
      this.fs = undefined;
      for (const [ports, device] of options.devices) {
        this.board.io.attach(ports, device);
      }
    } else if (options.hostFs === 'none') {
      this.board = new Board({ mode: 'lrexos' });
      this.fs = undefined;
    } else {
      this.fs = options.hostFs ?? hostFsWith();
      this.board = new Board({ mode: 'lrexos', hostFs: this.fs });
    }
    this.board.history.setRecording(false);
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

  /**
   * OS が入力を待つか、CPU が止まるまで動かす。
   * Z80-Lens が実装していない命令に着いたら、例外を投げる（Z80-Lens は状態を変えずに戻るので、進まない）。
   */
  run(limit = 200_000_000): RunResult {
    const breakpoints = new Set([this.waitAddress]);
    // スタックを測るときは、1 命令ずつ進めて、命令の後の SP を見る
    const step = this.trackStack ? { maxSteps: 1 } : { maxTStates: SLICE };
    let text = '';
    let tStates = 0;
    let first = true;
    while (tStates < limit) {
      const summary = runBatch(this.board, { ...step, breakpoints, ignoreBreakpointAtStart: first });
      first = false;
      tStates += summary.tStates;
      if (this.trackStack && summary.steps > 0) {
        this.noteSp(this.board.cpu.getState().SP);
      }
      text += String.fromCharCode(...this.board.uart.takeOutput());
      if (summary.stopReason === 'unimplemented') {
        const pc = this.board.cpu.pc;
        const bytes = [0, 1, 2, 3].map((offset) => this.board.memory.peek((pc + offset) & 0xFFFF));
        const hex = (value: number, width: number) => value.toString(16).toUpperCase().padStart(width, '0');
        throw new Error(
          `unimplemented opcode at 0x${hex(pc, 4)}: ${bytes.map((byte) => hex(byte, 2)).join(' ')}; output so far: ${JSON.stringify(text)}`,
        );
      }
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
   * スタックの、今使っていない部分（SP より下）を埋め直し、SP の記録を消す。この後の stackUsed は、ここから後の
   * 動きでいちばん深くなったところを返す。whole なら、領域の全体を埋める（OS がスタックを初めから使い直す場面の前に使う）。
   * OS が入力を待って止まっているときに呼ぶ（割り込みは無いので、SP より下に生きている値は無い）。
   */
  refillStack(whole = false): void {
    const end = whole ? KSTACK_END : this.board.cpu.getState().SP;
    if (end < KSTACK_START || end > KSTACK_END) {
      throw new Error(`SP is outside the OS stack: 0x${end.toString(16)}`);
    }
    this.board.memory.load(KSTACK_START, new Array<number>(end - KSTACK_START).fill(STACK_FILL));
    this.deepestBySp = 0;
    this.spOutside = 0;
  }

  /**
   * 命令の後の SP を記録する。0x0000 は空のスタック。OS の変数とスタックの領域（0xF000〜）なら、深さに数える
   * （変数の領域まで下がっていれば、1 KiB を超える深さになる）。それより下（0 ページ、アプリの領域、OS のコードの
   * 領域）は、OS のスタックではないので、命令の数だけ数える。
   */
  private noteSp(sp: number): void {
    if (sp === 0) {
      return;
    }
    if (sp >= KDATA_START) {
      this.deepestBySp = Math.max(this.deepestBySp, KSTACK_END - sp);
    } else {
      this.spOutside++;
    }
  }

  /**
   * 命令の後の SP の最小値から出した、OS のスタックの使用量（バイト）。trackStack を指定したときだけ測る。
   * SP を動かして取っただけで、まだ書いていない場所も数える。
   */
  stackUsedBySp(): number {
    if (!this.trackStack) {
      throw new Error('stackUsedBySp needs the trackStack option');
    }
    return this.deepestBySp;
  }

  /**
   * 埋めた値が書き換わった、いちばん下の番地から出した、OS のスタックの使用量（バイト）。
   * SP を通さない書き込みも、測り終えたときに埋めた値と違っていれば見つかる。書かずに取っただけの場所は数えない。
   * 埋めた値（0xAA）と同じ値を書いた場所と、書いた後で 0xAA に戻した場所は、見つからない。
   */
  stackUsedByFill(): number {
    for (let address = KSTACK_START; address < KSTACK_END; address++) {
      if (this.board.memory.peek(address) !== STACK_FILL) {
        return KSTACK_END - address;
      }
    }
    return 0;
  }

  /** OS のスタックの使用量（バイト）。2 つの測り方の、大きいほう（docs/architecture.md の AD-03）。 */
  stackUsed(): number {
    return Math.max(this.stackUsedByFill(), this.trackStack ? this.deepestBySp : 0);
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
