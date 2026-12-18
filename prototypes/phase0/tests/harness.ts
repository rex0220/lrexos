// Phase 0 の試作のテストの土台: Z80-Lens の core をソースのまま使い、SDCC で作った試作を動かす。
//
// - `loadIhx` / `readNoi`: build/ の Intel HEX と、記号の一覧（.noi）を読む
// - `Lab`: ボード 1 枚。C の関数を「呼んで、HALT まで走らせて、戻り値を読む」ことができる
//
// 1e（2 つのリポジトリの連携）の検証を兼ねる: ここが import するのは `@z80-lens/core` と
// `@z80-lens/loader` だけで、Z80-Lens の node_modules は使わない。

import { readFileSync } from 'node:fs';
import { Board, runBatch } from '@z80-lens/core';
import type { BoardMode, CpuState, IODevice, ProgramImage, StopReason } from '@z80-lens/core';
import { parseIntelHex } from '@z80-lens/loader';

const BUILD = new URL('../build/', import.meta.url);

/** build/ の Intel HEX を読む。 */
export function loadIhx(name: string): ProgramImage {
  const result = parseIntelHex(readFileSync(new URL(name, BUILD), 'utf8'));
  if (!result.ok) {
    throw new Error(`${name}: ${JSON.stringify(result.error)}`);
  }
  return { segments: result.program.segments, entry: result.program.entry };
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

/** 関数の呼び出しから戻る先（ここに HALT を置く）。 */
export const RETURN_TRAP = 0x0040;

export interface CallOptions {
  /** 呼ぶ前のレジスタ（A・HL・DE など。指定しないものは今の値のまま）。 */
  readonly regs?: Partial<Pick<CpuState, 'A' | 'B' | 'C' | 'D' | 'E' | 'H' | 'L' | 'IX' | 'IY'>>;
  /** スタックで渡す引数（16bit。並びは C の引数の順。sdcccall(1) の 3 つ目以降）。 */
  readonly stackArgs?: readonly number[];
  /** スタックの上の端（呼ぶ前の SP）。 */
  readonly stackTop?: number;
  /** 進めてよい T ステートの上限。 */
  readonly limitTStates?: number;
}

export interface CallResult {
  readonly stopReason: StopReason;
  readonly tStates: number;
  readonly steps: number;
  /** 戻った後のレジスタ。 */
  readonly state: CpuState;
  /** 呼ぶ前の SP。呼ばれた側がスタックの引数を取り除いたかを、`state.SP` と比べて見る。 */
  readonly spBefore: number;
}

export class Lab {
  readonly board: Board;

  constructor(mode: BoardMode = 'cpm', recording = false) {
    this.board = new Board({ mode });
    this.board.history.setRecording(recording);
  }

  load(image: ProgramImage): void {
    this.board.loadProgram(image);
    this.board.memory.load(RETURN_TRAP, [0x76]); // HALT
  }

  attach(ports: readonly number[], device: IODevice): void {
    this.board.io.attach(ports, device);
  }

  /** `address` の関数を呼び、HALT（RETURN_TRAP）まで走らせる。 */
  call(address: number, options: CallOptions = {}): CallResult {
    const { cpu, memory } = this.board;
    let sp = options.stackTop ?? 0x9000;
    // 引数は右から積む（いちばん左の引数が、戻り先のすぐ上）。
    for (const value of [...(options.stackArgs ?? [])].reverse()) {
      sp = (sp - 2) & 0xFFFF;
      memory.load(sp, [value & 0xFF, (value >> 8) & 0xFF]);
    }
    const spBefore = sp;
    sp = (sp - 2) & 0xFFFF;
    memory.load(sp, [RETURN_TRAP & 0xFF, RETURN_TRAP >> 8]);
    cpu.setState({ ...options.regs, PC: address, SP: sp, halted: false });
    // 履歴を記録しているときは、ボードを直接書き換えたので、記録を捨てる（History の決まり）。
    this.board.history.clear();
    const summary = runBatch(this.board, { maxTStates: options.limitTStates ?? 50_000_000 });
    return {
      stopReason: summary.stopReason,
      tStates: summary.tStates,
      steps: summary.steps,
      state: cpu.getState(),
      spBefore,
    };
  }

  peek(address: number, length: number): number[] {
    return Array.from({ length }, (_, offset) => this.board.memory.peek((address + offset) & 0xFFFF));
  }

  poke(address: number, bytes: ArrayLike<number>): void {
    this.board.memory.load(address, bytes);
  }
}

/** DE を 16bit の値で。 */
export function de(state: CpuState): number {
  return (state.D << 8) | state.E;
}

/** HL を 16bit の値で。 */
export function hl(state: CpuState): number {
  return (state.H << 8) | state.L;
}
