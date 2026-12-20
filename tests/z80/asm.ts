// 試験用の小さな機械語のプログラムを、手で組み立てて動かす道具（docs/architecture.md の 6.1。Phase 3 Step 1）。
//
// ローダーと libc より前に、システムコールの入口・program_start・program_exit を確かめるために使う。
// 命令は、テストが使うものだけを置く（どれも Z80 の公式の命令）。番地とラベルの計算はしない（番地は数で書く）。
import { le16 } from './bios';
import type { CallResult, LrexMachine } from './machine';

type Bytes = readonly number[];

/** 命令とデータを、書いた順につなぐ。 */
export function code(...parts: readonly Bytes[]): number[] {
  return parts.flat();
}

export const ld = {
  /** ld hl,#nn */
  hl: (nn: number): Bytes => [0x21, ...le16(nn)],
  /** ld de,#nn */
  de: (nn: number): Bytes => [0x11, ...le16(nn)],
  /** ld bc,#nn */
  bc: (nn: number): Bytes => [0x01, ...le16(nn)],
  /** ld sp,#nn */
  sp: (nn: number): Bytes => [0x31, ...le16(nn)],
  /** ld ix,#nn */
  ix: (nn: number): Bytes => [0xDD, 0x21, ...le16(nn)],
  /** ld iy,#nn */
  iy: (nn: number): Bytes => [0xFD, 0x21, ...le16(nn)],
  /** ld a,i（P/V フラグ = IFF2） */
  aI: (): Bytes => [0xED, 0x57],
};

export const store = {
  /** ld (nn),hl */
  hl: (nn: number): Bytes => [0x22, ...le16(nn)],
  /** ld (nn),de */
  de: (nn: number): Bytes => [0xED, 0x53, ...le16(nn)],
  /** ld (nn),bc */
  bc: (nn: number): Bytes => [0xED, 0x43, ...le16(nn)],
  /** ld (nn),sp */
  sp: (nn: number): Bytes => [0xED, 0x73, ...le16(nn)],
  /** ld (nn),ix */
  ix: (nn: number): Bytes => [0xDD, 0x22, ...le16(nn)],
  /** ld (nn),iy */
  iy: (nn: number): Bytes => [0xFD, 0x22, ...le16(nn)],
};

/** push af / pop hl（F を L に取り出す） */
export const afToHl: Bytes = [0xF5, 0xE1];
/** rst 0x08（システムコール） */
export const rst08: Bytes = [0xCF];
/** ret */
export const ret: Bytes = [0xC9];
/** halt */
export const halt: Bytes = [0x76];
/** call nn */
export function call(nn: number): Bytes {
  return [0xCD, ...le16(nn)];
}
/** jp nn */
export function jp(nn: number): Bytes {
  return [0xC3, ...le16(nn)];
}

/**
 * システムコールを 1 回呼び、結果（DE）を result の番地に置く: ld hl,#block / rst 0x08 / ld (result),de。
 */
export function syscall(block: number, result: number): number[] {
  return code(ld.hl(block), rst08, store.de(result));
}

/**
 * システムコールの番号（docs/syscall.md の 1.2 の表の値。include/lrexos/syscall.h と合うことは、syscall.test.ts が
 * 確かめる）。
 */
export const SYS = {
  EXIT: 1, OPEN: 2, CLOSE: 3, READ: 4, WRITE: 5, STAT: 6, UNLINK: 7,
  MKDIR: 8, OPENDIR: 9, READDIR: 10, CLOSEDIR: 11, UNAME: 12,
} as const;

/** 引数のブロック（7 バイト。docs/abi-z80.md の 5.1）。 */
export function sysargs(number: number, a0 = 0, a1 = 0, a2 = 0): number[] {
  return [number & 0xFF, ...le16(a0), ...le16(a1), ...le16(a2)];
}

/** テストのプログラムを置く番地（0x0100 は LrexMachine.call の戻り先のブレークポイントなので、避ける）。 */
export const PROGRAM_CODE = 0x0200;
/** program_info_t（入口・初めの SP・argc・argv。2 バイトずつ。docs/abi-z80.md の 6 章）を置く番地。 */
export const PROGRAM_INFO = 0x0180;
/** アプリの初めの SP と、argv の既定の番地（docs/abi-z80.md の 1 章）。 */
export const PROGRAM_SP = 0x9F00;
export const PROGRAM_ARGV = 0x9F10;

export interface ProgramOptions {
  readonly sp?: number;
  readonly argc?: number;
  readonly argv?: number;
  /** プログラムがコンソールへ出すのを許す。 */
  readonly console?: boolean;
}

/**
 * プログラムを PROGRAM_CODE に置き、OS が入力を待っている間に program_start を直接呼んで動かす。戻り値の value が、
 * program_start が返した終了の値。SP と IX が戻ったことは LrexMachine.call が確かめる。終わった後に kernel_sp が
 * 0（アプリが動いていない印）でなければ、失敗にする。
 */
export function startProgram(machine: LrexMachine, program: readonly number[], options: ProgramOptions = {}): CallResult {
  machine.poke(PROGRAM_CODE, program);
  machine.poke(PROGRAM_INFO, [
    ...le16(PROGRAM_CODE),
    ...le16(options.sp ?? PROGRAM_SP),
    ...le16(options.argc ?? 0),
    ...le16(options.argv ?? PROGRAM_ARGV),
  ]);
  const result = machine.call('_program_start', { hl: PROGRAM_INFO }, { console: options.console === true });
  const kernelSp = machine.peek(machine.symbol('_kernel_sp'), 2);
  if (kernelSp[0] !== 0 || kernelSp[1] !== 0) {
    throw new Error(`kernel_sp is not 0 after the program: ${JSON.stringify(kernelSp)}`);
  }
  return result;
}
