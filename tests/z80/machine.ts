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

/** build/（base を渡せば、そのディレクトリ）の Intel HEX を読む。OS は 0x0000 から動く。 */
export function loadIhx(name: string, base: URL = BUILD): ProgramImage {
  const result = parseIntelHex(readFileSync(new URL(name, base), 'utf8'));
  if (!result.ok) {
    throw new Error(`${name}: ${JSON.stringify(result.error)}`);
  }
  return { segments: result.program.segments, entry: 0x0000 };
}

/** 記号の一覧（.noi）を読む（名前 → 番地）。名前の文字列は build/ からの相対パス。URL はそのまま読む。 */
export function readNoi(name: string | URL): ReadonlyMap<string, number> {
  const symbols = new Map<string, number>();
  for (const line of readFileSync(typeof name === 'string' ? new URL(name, BUILD) : name, 'utf8').split('\n')) {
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
/** アプリの領域（docs/abi-z80.md の 1 章）。SP がここにあれば、アプリのスタック。 */
export const APP_START = 0x0100;
export const APP_END = 0xA000;
/** 引数の領域の始まり（docs/abi-z80.md の 4.1）。アプリのスタックは、ここから下へ伸びる。 */
export const APP_ARGS = 0x9F00;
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
   * OS のイメージ（lrexos.ihx）と記号の一覧（lrexos.noi）のあるディレクトリ（`/` で終わる URL）。省くと、build/。
   * 変えた OS を別の場所に作って動かすときに使う（guide.test.ts）。
   */
  readonly build?: URL;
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
  /**
   * 実行の履歴に持つ命令の数。指定すると、起動して入力を待ったところから後を記録する（履歴の位置 0 が、その
   * ところ）。省くと、記録しない（速い）。lrexos モードのボードだけ。
   */
  readonly historyCapacity?: number;
}

export interface RunResult {
  /** この間に OS が出した文字（そのまま。改行は CR LF）。 */
  readonly text: string;
  /** 入力待ち（または停止）に着くまでの T ステート。 */
  readonly tStates: number;
  /** CPU が HALT で止まった。 */
  readonly halted: boolean;
}

/**
 * 関数を直接呼んだときの戻り先（docs/architecture.md の 6.1）。アプリの領域の先頭で、テストは何も置かない
 * （テストのコードは 0x0200 から置く）。ここに置いたブレークポイントで止めるので、中身は実行しない。
 */
export const CALL_RETURN = 0x0100;
/** 関数を直接呼ぶときに IX に置く値。呼ばれた側は IX を保つ（docs/abi-z80.md の 2.2）ので、戻ったときも同じはず。 */
export const CALL_IX = 0x5AA5;

/** 関数を直接呼ぶときの引数の置き場所（docs/abi-z80.md の 2.2。__sdcccall(1)）。 */
export interface CallArgs {
  readonly a?: number;
  readonly hl?: number;
  readonly de?: number;
  /** 1 番目が A の関数の、8 ビットの 2 番目の引数（hl と一緒には指定できない）。 */
  readonly l?: number;
  /**
   * スタックの引数（左の引数から順に）。各引数はバイトの並び（8 ビットは 1 バイト、16 ビットは 2 バイト、
   * 32 ビットは 4 バイト。リトルエンディアン）。いちばん左の引数が、戻り先のすぐ上に来る。
   */
  readonly stack?: readonly (readonly number[])[];
}

export interface CallOptions {
  /** 戻るまでの T ステートの上限（既定は 50,000,000）。 */
  readonly limit?: number;
  /** コンソールへの出力を許す（tty へ書く関数を確かめるとき）。既定は、出力したら失敗にする。 */
  readonly console?: boolean;
}

export interface CallResult {
  readonly a: number;
  readonly de: number;
  readonly hl: number;
  /** DE を符号付きの 16 ビットとして読んだ値（int16_t の戻り値）。 */
  readonly value: number;
  /** 呼んでから戻るまでの T ステート。 */
  readonly tStates: number;
  /** 関数がコンソールへ出した文字（options.console のときだけ、空でないことがある）。 */
  readonly output: string;
}

export class LrexMachine {
  readonly board: Board;
  /** ボードにつないだ HostFS（ホスト側の入口で、中身を見たり変えたりする）。HostFS の無いボードでは undefined。 */
  readonly fs: HostFs | undefined;
  readonly symbols: ReadonlyMap<string, number>;
  /** 起動から今までに OS が出した文字。 */
  output = '';
  /** 起動から、最初の入力待ちまで。 */
  readonly boot: RunResult;

  /**
   * SP がアプリの領域（0x0100〜0x9FFF）にあった命令の数（trackStack のとき）。アプリが動いている間の数。
   */
  spInApp = 0;
  /**
   * SP が、OS の変数とスタックの領域にも、アプリの領域にも無かった命令の数（trackStack のとき。0x0001〜0x00FF の
   * 0 ページと、0xA000〜0xEFFF の OS のコードの領域）。誤った SP の数で、0 のはず（docs/architecture.md の AD-03）。
   */
  spOutside = 0;

  private readonly waitAddress: number;
  private readonly trackStack: boolean;
  /** 命令の後の SP から出した、スタックの深さの最大（trackStack のとき）。 */
  private deepestBySp = 0;
  /** アプリの領域にあった SP の最小値（trackStack のとき。無ければ APP_ARGS）。 */
  private lowestAppSp = APP_ARGS;

  constructor(options: MachineOptions = {}) {
    const build = options.build ?? BUILD;
    this.symbols = readNoi(new URL('lrexos.noi', build));
    this.trackStack = options.trackStack === true;
    this.waitAddress = this.symbol('_bios_console_rx_ready');
    const capacity = options.historyCapacity === undefined ? {} : { historyCapacity: options.historyCapacity };
    if (options.devices !== undefined) {
      if (options.hostFs !== undefined || options.historyCapacity !== undefined) {
        throw new Error('devices (a cpm board) cannot be used with hostFs or historyCapacity (a lrexos board)');
      }
      this.board = new Board({ mode: 'cpm' });
      this.fs = undefined;
      for (const [ports, device] of options.devices) {
        this.board.io.attach(ports, device);
      }
    } else if (options.hostFs === 'none') {
      this.board = new Board({ mode: 'lrexos', ...capacity });
      this.fs = undefined;
    } else {
      this.fs = options.hostFs ?? hostFsWith();
      this.board = new Board({ mode: 'lrexos', hostFs: this.fs, ...capacity });
    }
    this.board.history.setRecording(false);
    this.board.loadProgram(loadIhx('lrexos.ihx', build));
    this.board.memory.load(KSTACK_START, new Array<number>(KSTACK_END - KSTACK_START).fill(STACK_FILL));
    options.beforeBoot?.(this.board);
    this.boot = this.run();
    if (options.historyCapacity !== undefined) {
      this.board.history.setRecording(true);
    }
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
    return this.runStopping([], () => undefined, limit);
  }

  /**
   * run と同じに動かし、途中で PC が stops の番地に着くたびに、onStop（着いた番地）を呼んでから続ける
   * （その番地の命令を実行する前に呼ぶ。アプリの途中のレジスタとメモリを見るのに使う）。
   */
  runStopping(stops: readonly number[], onStop: (pc: number) => void, limit = 200_000_000): RunResult {
    const breakpoints = new Set([this.waitAddress, ...stops]);
    const stopAt = new Set(stops);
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
        throw this.unimplemented(text);
      }
      if (summary.stopReason === 'halted' || summary.stopReason === 'waiting') {
        this.output += text;
        return { text, tStates, halted: true };
      }
      if (stopAt.has(this.board.cpu.pc) && summary.stopReason === 'breakpoint') {
        onStop(this.board.cpu.pc);
        first = true; // 同じ番地のブレークポイントで、また止まらない
        continue;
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

  /** Z80-Lens が実装していない命令に着いたときの誤り（番地とバイトを付ける）。 */
  private unimplemented(text: string): Error {
    const pc = this.board.cpu.pc;
    const bytes = [0, 1, 2, 3].map((offset) => this.board.memory.peek((pc + offset) & 0xFFFF));
    return new Error(
      `unimplemented opcode at 0x${hex(pc, 4)}: ${bytes.map((byte) => hex(byte, 2)).join(' ')}; output so far: ${JSON.stringify(text)}`,
    );
  }

  /**
   * OS が入力を待っている間に、.noi の名前の関数（または番地。テストが置いたコード）を直接呼ぶ
   * （docs/architecture.md の 6.1）。
   * 引数は args の置き場所に置き、スタックは待っている OS の SP の下を使う。戻り先は CALL_RETURN。
   * 戻ったら、SP が呼ぶ前の位置（スタックの引数を取り除いた位置）で、IX が呼ぶ前の値（CALL_IX）のままである
   * ことを確かめ、CPU のレジスタを呼ぶ前の状態に戻す（OS は入力を待ち続ける）。メモリと HostFS の変化は残る。
   * 関数が出力したり（options.console のときを除く）、止まったり、limit の T ステートの中で戻らなかったりしたら、
   * 失敗にする。
   */
  call(target: string | number, args: CallArgs = {}, options: CallOptions = {}): CallResult {
    const name = typeof target === 'string' ? target : `0x${hex(target, 4)}`;
    const entry = typeof target === 'string' ? this.symbol(target) : target;
    const limit = options.limit ?? 50_000_000;
    const cpu = this.board.cpu;
    if (cpu.pc !== this.waitAddress) {
      throw new Error(`call(${name}) needs the OS to be waiting for input`);
    }
    if (args.l !== undefined && args.hl !== undefined) {
      throw new Error('l and hl cannot be used together');
    }
    const saved = cpu.getState();
    const stackBytes = (args.stack ?? []).flat();
    const argumentsAt = (saved.SP - stackBytes.length) & 0xFFFF;
    if (stackBytes.length > 0) {
      this.board.memory.load(argumentsAt, stackBytes);
    }
    const sp = (argumentsAt - 2) & 0xFFFF;
    this.board.memory.load(sp, [CALL_RETURN & 0xFF, CALL_RETURN >> 8]);
    const hl = args.hl ?? args.l ?? 0;
    const de = args.de ?? 0;
    cpu.setState({
      A: args.a ?? 0,
      H: (hl >> 8) & 0xFF,
      L: hl & 0xFF,
      D: (de >> 8) & 0xFF,
      E: de & 0xFF,
      IX: CALL_IX,
      PC: entry,
      SP: sp,
    });

    const breakpoints = new Set([CALL_RETURN]);
    let tStates = 0;
    let text = '';
    while (cpu.pc !== CALL_RETURN) {
      if (tStates >= limit) {
        throw new Error(`${name} did not return within ${limit} T-states`);
      }
      // 1 回の実行は、上限の残りまで（1 命令の途中では止まらないので、越えた分は下で確かめる）
      const step = this.trackStack ? { maxSteps: 1 } : { maxTStates: Math.min(SLICE, limit - tStates) };
      const summary = runBatch(this.board, { ...step, breakpoints });
      tStates += summary.tStates;
      if (tStates > limit) {
        throw new Error(`${name} did not return within ${limit} T-states (${tStates})`);
      }
      if (this.trackStack && summary.steps > 0) {
        this.noteSp(cpu.getState().SP);
      }
      text += String.fromCharCode(...this.board.uart.takeOutput());
      if (summary.stopReason === 'unimplemented') {
        throw this.unimplemented(text);
      }
      if (summary.stopReason === 'halted' || summary.stopReason === 'waiting') {
        throw new Error(`${name} halted; output so far: ${JSON.stringify(text)}`);
      }
    }
    if (text !== '' && options.console !== true) {
      throw new Error(`${name} wrote to the console: ${JSON.stringify(text)}`);
    }
    this.output += text;
    const state = cpu.getState();
    if (state.SP !== saved.SP) {
      throw new Error(
        `${name} returned with SP 0x${hex(state.SP, 4)}, not 0x${hex(saved.SP, 4)}: check the arguments on the stack`,
      );
    }
    if (state.IX !== CALL_IX) {
      throw new Error(`${name} returned with IX 0x${hex(state.IX, 4)}, not 0x${hex(CALL_IX, 4)}: IX must be preserved`);
    }
    cpu.setState(saved);
    const result = (state.D << 8) | state.E;
    return {
      a: state.A,
      de: result,
      hl: (state.H << 8) | state.L,
      value: result >= 0x8000 ? result - 0x10000 : result,
      tStates,
      output: text,
    };
  }

  /** メモリを読む（状態を変えない）。 */
  peek(address: number, length: number): number[] {
    return Array.from({ length }, (_, offset) => this.board.memory.peek((address + offset) & 0xFFFF));
  }

  /** メモリに書く。 */
  poke(address: number, bytes: ArrayLike<number>): void {
    this.board.memory.load(address, bytes);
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
    this.spInApp = 0;
    this.spOutside = 0;
    this.lowestAppSp = APP_ARGS;
  }

  /**
   * 命令の後の SP を記録する。0x0000 は空のスタック。OS の変数とスタックの領域（0xF000〜）なら、深さに数える
   * （変数の領域まで下がっていれば、1 KiB を超える深さになる）。それより下は、OS のスタックではない:
   * アプリの領域なら、命令の数（spInApp）と SP の最小値（lowestAppSp。アプリのスタックの深さ。AD-03）を記録する。
   * 0 ページと OS のコードの領域なら、誤った SP の命令の数（spOutside）を数える。
   */
  private noteSp(sp: number): void {
    if (sp === 0) {
      return;
    }
    if (sp >= KDATA_START) {
      this.deepestBySp = Math.max(this.deepestBySp, KSTACK_END - sp);
    } else if (sp >= APP_START && sp < APP_END) {
      this.spInApp++;
      this.lowestAppSp = Math.min(this.lowestAppSp, sp);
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

  /**
   * 命令の後の SP の最小値から出した、アプリのスタックの使用量（バイト。trackStack のとき）。アプリのスタックは、
   * 引数の領域（0x9F00）のすぐ下から下へ伸びる（入口の SP は、main_returned を積んだ 0x9EFE。abi-z80.md 4.1）ので、
   * 0x9F00 からの深さとする。refillStack で測り直す。
   */
  appStackUsedBySp(): number {
    if (!this.trackStack) {
      throw new Error('appStackUsedBySp needs the trackStack option');
    }
    return APP_ARGS - this.lowestAppSp;
  }

  /** OS のスタックの使用量（バイト）。2 つの測り方の、大きいほう（docs/architecture.md の AD-03）。 */
  stackUsed(): number {
    return Math.max(this.stackUsedByFill(), this.trackStack ? this.deepestBySp : 0);
  }
}

/** 16 進の文字列（大文字、width 桁）。 */
function hex(value: number, width: number): string {
  return value.toString(16).toUpperCase().padStart(width, '0');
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

  /** failing のコマンドは、STATUS を ERROR（0x01）にする（ARGUMENT には、答えるはずだった値が残る）。後から変えられる。 */
  constructor(
    private readonly version: number,
    public failing?: number,
  ) {}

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
    this.status = value === this.failing ? 0x01 : 0x00;
    this.argument = value === 0x02 ? this.version : 0;
  }
}
