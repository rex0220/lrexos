// システムコールの入口（RST 08h）・振り分け・アプリの始まりと終わりを、Z80 で確かめる（Phase 3 Step 1。
// docs/syscall.md の 1 章・6 章・10 章、docs/abi-z80.md の 5・6 章、docs/architecture.md の 3.3〜3.5・6.1・AD-27。
// 要件 SYS-01、SYS-02、SYS-03、SYS-08、MEM-06、ERR-05、EXE-04、EXE-05、CON-05）。
//
// ローダーより前なので、手で組み立てた小さな機械語のプログラム（tests/z80/asm.ts）を 0x0200 に置き、OS が入力を
// 待っている間に program_start を直接呼んで動かす（architecture.md の 6.1）。program_start から戻った SP と IX の
// 確かめ（LrexMachine.call）が、そのまま program_exit の確かめになる。細かな組み合わせは、ホストのテスト
// （tests/host/test_syscall.c）が確かめる。ここでは、入口のアセンブラ、SDCC が作った振り分けのコード、本当の番地の
// 境界、app_area の記号（0x0100）を確かめる。tty の入力待ちの Break は、シェルからプログラムを動かす Step 2 で確かめる。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GUARD, O, errno, le16, pattern } from './bios';
import { LRX_TYPE } from './kernel';
import { LrexMachine, VERSION } from './machine';
import type { CallResult } from './machine';
import {
  PROGRAM_ARGV, PROGRAM_CODE, PROGRAM_SP, SYS, afToHl, call, code, halt, ld, ret, rst08, startProgram, store,
  syscall, sysargs,
} from './asm';
import type { ProgramOptions } from './asm';

const CODE = PROGRAM_CODE;
/** 引数のブロックを置く番地（8 バイトずつ）。 */
const BLOCK = 0x0300;
/** パスとバッファ。 */
const DATA = 0x0400;
const DATA_2 = 0x0500;
/** 結果の構造体。 */
const RECORD = 0x0600;
/** プログラムの中の、呼ばれる側のコード。 */
const SUB = 0x0700;
/** プログラムが、システムコールの結果（DE）を 2 バイトずつ置く番地。 */
const RESULT = 0x0800;
const STACK = PROGRAM_SP;
const ARGV = PROGRAM_ARGV;

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
const cstring = (text: string) => [...ascii(text), 0];
const signed = (value: number) => (value >= 0x8000 ? value - 0x10000 : value);

function word(machine: LrexMachine, address: number): number {
  const bytes = machine.peek(address, 2);
  return (bytes[0] ?? 0) | ((bytes[1] ?? 0) << 8);
}

function putFile(machine: LrexMachine, path: string, data: Uint8Array): void {
  const result = machine.fs?.writeFile(path, data);
  if (result?.ok !== true) {
    throw new Error(`writeFile(${path}) failed: ${JSON.stringify(result)}`);
  }
}

/** プログラムを動かす（startProgram）。終わった後の kernel_sp が 0 であることも確かめる。 */
function start(machine: LrexMachine, program: readonly number[], options: ProgramOptions = {}): CallResult {
  const result = startProgram(machine, program, options);
  expect(word(machine, machine.symbol('_kernel_sp'))).toBe(0);
  return result;
}

/**
 * 番地 blocks のブロックで、順にシステムコールを呼ぶプログラムを動かす。各結果（符号付き）を返す。
 * プログラムは、最後に DE = 0 で RET する（終了コード 0）。
 */
function callBlocks(machine: LrexMachine, blocks: readonly number[], options: ProgramOptions = {}): number[] {
  const program = blocks.flatMap((block, index) => syscall(block, RESULT + 2 * index));
  const run = start(machine, [...program, ...ld.de(0), ...ret], options);
  expect(run.value).toBe(0);
  return blocks.map((_, index) => signed(word(machine, RESULT + 2 * index)));
}

/** 引数のブロックを BLOCK から 8 バイトずつ置き、順に呼ぶ。各結果（符号付き）を返す。 */
function sys(machine: LrexMachine, blocks: readonly (readonly number[])[], options: ProgramOptions = {}): number[] {
  blocks.forEach((block, index) => machine.poke(BLOCK + 8 * index, block));
  return callBlocks(machine, blocks.map((_, index) => BLOCK + 8 * index), options);
}

describe('入口と、アプリの始まりと終わり（abi-z80.md の 5・6 章。要件 SYS-01、EXE-04、EXE-05）', () => {
  it('0x0008 は syscall_entry へ飛ぶ。アプリが動いていないときの RST 08h は、何もせずに -ENOSYS（errno.h と同じ値）', () => {
    const machine = new LrexMachine();
    expect(machine.peek(0x0008, 3)).toEqual([0xC3, ...le16(machine.symbol('syscall_entry'))]);
    expect(machine.symbol('_app_area')).toBe(0x0100);
    // 正しい write(1, "ok\n", 3) のブロックでも、何も出さない（出したら call が失敗にする）
    machine.poke(DATA, ascii('ok\n'));
    machine.poke(BLOCK, sysargs(SYS.WRITE, 1, DATA, 3));
    machine.poke(CODE, code(rst08, ret));
    for (const a of [0x00, 0xff]) { // A に残っている値によらない
      expect(machine.call(CODE, { a, hl: BLOCK }).value).toBe(-errno('ENOSYS'));
    }
    expect(word(machine, machine.symbol('_kernel_sp'))).toBe(0);
    // OS は入力を待ち続けている
    expect(machine.line('pwd')).toBe('pwd\n/\nlrex:/$ ');
  });

  it('入口の状態: HL = argc、DE = argv、SP は初めの SP の 2 つ下で、戻り先は main_returned。割り込みは禁止のまま', () => {
    const machine = new LrexMachine();
    const program = code(
      store.hl(RESULT), store.de(RESULT + 2), store.sp(RESULT + 4),
      ld.aI(), afToHl, store.hl(RESULT + 6), // L = F（P/V = IFF2）
      ld.de(0), ret,
    );
    for (const [sp, argc, argv] of [[STACK, 3, ARGV], [0x5000, 1, 0x9F02], [STACK, 0, 0x9F00]] as const) {
      machine.poke(RESULT, new Array<number>(8).fill(GUARD));
      expect(start(machine, program, { sp, argc, argv }).value).toBe(0);
      expect(word(machine, RESULT)).toBe(argc);
      expect(word(machine, RESULT + 2)).toBe(argv);
      expect(word(machine, RESULT + 4)).toBe(sp - 2);
      expect(word(machine, sp - 2)).toBe(machine.symbol('main_returned'));
      expect(word(machine, RESULT + 6) & 0x04).toBe(0);
    }
  });

  it('入口から RET で戻ると、DE の下位 8 ビットが終了コード。Break は確かめない（SC-05、6 章）', () => {
    const machine = new LrexMachine();
    for (const [de, status] of [[0x0000, 0], [0x0007, 7], [0x1234, 0x34], [0x0100, 0], [0xFFFF, 255]] as const) {
      expect(start(machine, code(ld.de(de), ret)).value, `DE 0x${de.toString(16)}`).toBe(status);
    }
    // Break が来ていても、RET では ^C を出さず、終了コードで終わる。Break は残る（次の入力待ちが受ける）
    machine.board.uart.sendBreak();
    expect(start(machine, code(ld.de(5), ret)).value).toBe(5);
    expect(machine.board.uart.getState().breakDetected).toBe(true);
  });

  it('exit は戻らず、引数の下位 8 ビットが終了コード: exit(0)・exit(7)・exit(256) は 0・exit(-1) は 255（SC-05）', () => {
    const machine = new LrexMachine();
    for (const [argument, status] of [[0, 0], [7, 7], [256, 0], [0xFFFF, 255], [0x12FE, 0xFE]] as const) {
      machine.poke(BLOCK, sysargs(SYS.EXIT, argument));
      // exit の後ろの HALT に着いたら、call が失敗にする
      expect(start(machine, code(ld.hl(BLOCK), rst08, halt)).value, `exit(${argument})`).toBe(status);
    }
  });

  it('アプリが SP と IX を変えたまま exit しても、OS の SP と、呼んだ側の IX に戻る', () => {
    const machine = new LrexMachine();
    machine.poke(BLOCK, sysargs(SYS.EXIT, 3));
    // ld ix,#0x1111 / ld sp,#0x4000 / ld hl,#BLOCK / rst 08h（SP と IX の確かめは call が行う）
    expect(start(machine, code(ld.ix(0x1111), ld.sp(0x4000), ld.hl(BLOCK), rst08, halt)).value).toBe(3);
  });

  it('システムコールの前後で、アプリの SP と IX が保たれる。アプリのスタックは RST の戻り先の 2 バイトだけを使う', () => {
    const machine = new LrexMachine();
    machine.poke(DATA, ascii('ok\n'));
    machine.poke(BLOCK, sysargs(SYS.WRITE, 1, DATA, 3));
    const head = code(ld.ix(0x1357), store.sp(RESULT), ld.hl(BLOCK));
    const tail = code(store.de(RESULT + 2), store.sp(RESULT + 4), store.ix(RESULT + 6), ld.de(0), ret);
    // RST を直接
    machine.poke(0x9000, new Array<number>(0x9EFE - 0x9000).fill(GUARD));
    const direct = start(machine, code(head, rst08, tail), { console: true });
    expect(direct.output).toBe('ok\r\n');
    expect(word(machine, RESULT + 2)).toBe(3);
    expect(word(machine, RESULT)).toBe(STACK - 2);
    expect(word(machine, RESULT + 4)).toBe(STACK - 2);
    expect(word(machine, RESULT + 6)).toBe(0x1357);
    expect(word(machine, STACK - 4)).toBe(CODE + head.length + 1); // RST の次の番地
    expect(machine.peek(0x9000, STACK - 4 - 0x9000).every((byte) => byte === GUARD)).toBe(true);
    // 関数（call SUB。SUB は rst 08h / ret）の中から
    machine.poke(0x9000, new Array<number>(0x9EFE - 0x9000).fill(GUARD));
    machine.poke(SUB, code(rst08, ret));
    const nested = start(machine, code(head, call(SUB), tail), { console: true });
    expect(nested.output).toBe('ok\r\n');
    expect(word(machine, RESULT + 2)).toBe(3);
    expect(word(machine, RESULT + 4)).toBe(STACK - 2);
    expect(word(machine, RESULT + 6)).toBe(0x1357);
    expect(word(machine, STACK - 4)).toBe(CODE + head.length + 3); // call の次の番地
    expect(word(machine, STACK - 6)).toBe(SUB + 1); // RST の次の番地
    expect(machine.peek(0x9000, STACK - 6 - 0x9000).every((byte) => byte === GUARD)).toBe(true);
  });

  it('システムコールは、結果の範囲のほかのアプリのメモリを変えない（ブロックの 7 バイトと、SP より上の引数の領域を含む。abi-z80.md の 10 章）', () => {
    const machine = new LrexMachine();
    machine.poke(DATA, ascii('ok\n'));
    machine.poke(DATA_2, cstring('/'));
    const write = sysargs(SYS.WRITE, 1, DATA, 3);
    const stat = sysargs(SYS.STAT, DATA_2, RECORD + 1);
    machine.poke(BLOCK, write);
    machine.poke(BLOCK + 8, stat);
    machine.poke(RECORD, new Array<number>(7).fill(GUARD));
    const args = [...pattern(256, 5)];
    machine.poke(0x9F00, args);
    const run = start(machine, code(ld.hl(BLOCK), rst08, ld.hl(BLOCK + 8), rst08, ld.de(0), ret), { console: true });
    expect(run.output).toBe('ok\r\n');
    expect(machine.peek(BLOCK, 7)).toEqual(write);
    expect(machine.peek(BLOCK + 8, 7)).toEqual(stat);
    expect(machine.peek(0x9F00, 256)).toEqual(args);
    expect(machine.peek(RECORD, 7)).toEqual([GUARD, LRX_TYPE.DIR, 0, 0, 0, 0, GUARD]); // 結果の前後は変わらない
  });
});

describe('引数のブロックと番号（syscall.md の 1.2・1.3。要件 SYS-02、ERR-05）', () => {
  it('include/lrexos/syscall.h の番号とブロックの大きさは、1.2 の表と ABI の値', () => {
    const header = readFileSync(new URL('../../include/lrexos/syscall.h', import.meta.url), 'utf8');
    const defined = Object.fromEntries(
      [...header.matchAll(/^#define LRX_SYS_([A-Z]+)\s+(\d+)/gm)].map((match) => [match[1], Number(match[2])]),
    );
    expect(defined).toEqual(SYS);
    expect(/^#define LRX_SYSARGS_SIZE 7\b/m.test(header)).toBe(true);
    expect(sysargs(SYS.UNAME).length).toBe(7);
  });

  it('1〜12 のどれもが動く（本物の HostFS）', () => {
    const machine = new LrexMachine();
    machine.poke(DATA, cstring('/d'));
    machine.poke(DATA + 0x10, cstring('/d/f'));
    machine.poke(DATA_2, ascii('hello'));
    const [mkdir, create, write, close, open, read, close2, stat, opendir, readdir, closedir, unlink, uname] = sys(machine, [
      sysargs(SYS.MKDIR, DATA),
      sysargs(SYS.OPEN, DATA + 0x10, O.WRITE | O.CREATE),
      sysargs(SYS.WRITE, 3, DATA_2, 5),
      sysargs(SYS.CLOSE, 3),
      sysargs(SYS.OPEN, DATA + 0x10, O.READ),
      sysargs(SYS.READ, 3, DATA_2 + 0x10, 16),
      sysargs(SYS.CLOSE, 3),
      sysargs(SYS.STAT, DATA + 0x10, RECORD),
      sysargs(SYS.OPENDIR, DATA),
      sysargs(SYS.READDIR, 3, RECORD + 0x10),
      sysargs(SYS.CLOSEDIR, 3),
      sysargs(SYS.UNLINK, DATA + 0x10),
      sysargs(SYS.UNAME, RECORD + 0x80),
    ]);
    expect([mkdir, create, write, close, open, read, close2]).toEqual([0, 3, 5, 0, 3, 5, 0]);
    expect(machine.peek(DATA_2 + 0x10, 5)).toEqual(ascii('hello'));
    expect([stat, opendir, readdir, closedir, unlink, uname]).toEqual([0, 3, 1, 0, 0, 0]);
    expect(machine.peek(RECORD, 5)).toEqual([LRX_TYPE.FILE, 5, 0, 0, 0]);
    expect(machine.peek(RECORD + 0x10, 7)).toEqual([LRX_TYPE.FILE, 5, 0, 0, 0, ...cstring('f')]);
    expect(machine.fs?.readFile('/d/f').ok).toBe(false);
    expect(machine.fs?.handles()).toEqual([]);
    // exit（12 番目まで返ってきた後）
    machine.poke(BLOCK, sysargs(SYS.EXIT, 9));
    expect(start(machine, code(ld.hl(BLOCK), rst08, halt)).value).toBe(9);
  });

  it('番号の 0・13・255 は ENOSYS。番号は番地の引数より先に確かめる', () => {
    const machine = new LrexMachine();
    const enosys = -errno('ENOSYS');
    expect(sys(machine, [
      sysargs(0),
      sysargs(13),
      sysargs(255),
      sysargs(0, 0x0000, 0xA000, 0xFFFF), // 番地の引数も誤り
      sysargs(13, 0x0000, 0xA000, 0xFFFF),
      sysargs(SYS.UNAME, 0x0000), // 定義された番号なら、番地の検査に進む
    ])).toEqual([enosys, enosys, enosys, enosys, enosys, -errno('EFAULT')]);
  });

  it('ブロックの 7 バイトがアプリの領域に収まらなければ EFAULT（番号を読む前。16 ビットのあふれを含む）', () => {
    const machine = new LrexMachine();
    // 収まる: 0x0100〜0x0106 の close(99) は EBADF。上の端の 0x9FF9〜0x9FFF は close(2) で、引数を正しく読めば 0
    // （先に呼んでから、重なる 0x9FFA のブロックを置く）
    machine.poke(0x0100, sysargs(SYS.CLOSE, 99));
    machine.poke(0x9FF9, sysargs(SYS.CLOSE, 2));
    expect(callBlocks(machine, [0x0100, 0x9FF9])).toEqual([-errno('EBADF'), 0]);
    // 収まらない 0x9FFA: 6 バイトだけ置く（7 バイト目は 0xA000 の OS のコード）
    machine.poke(0x9FFA, sysargs(SYS.CLOSE, 99).slice(0, 6));
    const efault = -errno('EFAULT');
    expect(callBlocks(machine, [0x9FFA, 0xA000, 0x00FF, 0x00FA, 0x0000, 0xFFFA, 0xFFFF]))
      .toEqual([efault, efault, efault, efault, efault, efault, efault]);
  });

  it('番地の引数は、k_* の検査より先（1.3 の例: read(99, 0x9FF0, 40000) は EFAULT、read(99, 0x0100, 40000) は EBADF）', () => {
    const machine = new LrexMachine();
    machine.poke(DATA, cstring('/'));
    machine.poke(DATA_2, new Array<number>(128).fill(0x61)); // NUL の無い 128 バイト
    machine.poke(DATA_2 + 128, [0]);
    const efault = -errno('EFAULT');
    expect(sys(machine, [
      sysargs(SYS.READ, 99, 0x9FF0, 40000),
      sysargs(SYS.READ, 99, 0x0100, 40000),
      sysargs(SYS.STAT, 0x0000, 0x0000), // a0 → a1
      sysargs(SYS.STAT, DATA_2, 0x0000),
      sysargs(SYS.STAT, DATA, 0x0000),
      sysargs(SYS.READDIR, 99, 0x0000), // FD は誤りでも、番地が先
      sysargs(SYS.WRITE, 99, 0x0000, 1),
    ])).toEqual([efault, -errno('EBADF'), efault, -errno('ENAMETOOLONG'), efault, efault, efault]);
  });

  it('範囲の境界（0x00FF・0x0100・0x9FFF・0xA000、16 ビットのあふれ）。長さ 0 は番地を確かめない', () => {
    const machine = new LrexMachine();
    const efault = -errno('EFAULT');
    const ebadf = -errno('EBADF');
    const cases: readonly (readonly [number, number, number])[] = [
      [0x00FF, 1, efault],
      [0x0100, 1, ebadf],
      [0x9FFF, 1, ebadf],
      [0x9FFF, 2, efault],
      [0xA000, 1, efault],
      [0x0100, 0x9F00, ebadf], // 領域の全体
      [0x0100, 0x9F01, efault],
      [0xFFFF, 2, efault], // 番地 + 長さが 16 ビットであふれる
      [0x9000, 0x7001, efault], // 同じく（あふれると 0x0001）
      [0x0000, 1, efault], // NULL
      [0x0000, 0, ebadf], // 長さ 0
      [0xFFFF, 0, ebadf],
    ];
    expect(sys(machine, cases.map(([address, length]) => sysargs(SYS.READ, 99, address, length))))
      .toEqual(cases.map(([, , expected]) => expected));
  });

  it('パスの文字列: 領域の端で終わらなければ EFAULT、128 バイトに NUL が無ければ ENAMETOOLONG、127 バイトは通る', () => {
    const machine = new LrexMachine();
    const deep = `/${'a'.repeat(62)}/${'b'.repeat(63)}`; // 127 バイト
    expect(deep.length).toBe(127);
    machine.poke(DATA, cstring(deep));
    machine.poke(DATA_2, new Array<number>(128).fill(0x62));
    machine.poke(DATA_2 + 128, [0]);
    machine.poke(0x9FE0, [...new Array<number>(15).fill(0x63), 0]); // 0x9FEF が NUL
    machine.poke(0x9FF0, new Array<number>(16).fill(0x64)); // 0x9FFF まで NUL が無い
    const efault = -errno('EFAULT');
    expect(sys(machine, [
      sysargs(SYS.STAT, DATA, RECORD),
      sysargs(SYS.STAT, DATA_2, RECORD),
      sysargs(SYS.STAT, 0x9FE0, RECORD),
      sysargs(SYS.STAT, 0x9FF0, RECORD),
      sysargs(SYS.MKDIR, 0x0000),
      sysargs(SYS.MKDIR, 0x00FF),
      sysargs(SYS.OPENDIR, 0x9FFF), // 0x9FFF の 1 バイトは 0x64（NUL ではない）
    ])).toEqual([-errno('ENOENT'), -errno('ENAMETOOLONG'), -errno('ENOENT'), efault, efault, efault, efault]);
    // 0x9FFF が NUL なら、空の文字列として通り、パスの解決で ENOENT
    machine.poke(0x9FFF, [0]);
    expect(sys(machine, [sysargs(SYS.OPENDIR, 0x9FFF)])).toEqual([-errno('ENOENT')]);
  });

  it('結果の構造体の範囲は ABI の大きさで確かめる（stat 5 B・readdir 69 B・uname 48 B。領域の終わり 0x9FFF まで）', () => {
    const machine = new LrexMachine();
    machine.poke(DATA, cstring('/'));
    machine.poke(0x9F00, new Array<number>(0x100).fill(GUARD));
    const efault = -errno('EFAULT');
    expect(sys(machine, [
      sysargs(SYS.STAT, DATA, 0x9FFC),
      sysargs(SYS.STAT, DATA, 0x9FFB),
    ])).toEqual([efault, 0]);
    expect(machine.peek(0x9FFB, 5)).toEqual([LRX_TYPE.DIR, 0, 0, 0, 0]);
    expect(sys(machine, [
      sysargs(SYS.OPENDIR, DATA),
      sysargs(SYS.READDIR, 3, 0x9FBC),
      sysargs(SYS.READDIR, 3, 0x9FBB),
      sysargs(SYS.CLOSEDIR, 3),
    ])).toEqual([3, efault, 1, 0]);
    expect(machine.peek(0x9FBB, 9)).toEqual([LRX_TYPE.DIR, 0, 0, 0, 0, ...cstring('dev')]);
    expect(machine.peek(0x9FBA, 1)).toEqual([GUARD]);
    expect(sys(machine, [
      sysargs(SYS.UNAME, 0x9FD1),
      sysargs(SYS.UNAME, 0x9FD0),
    ])).toEqual([efault, 0]);
    expect(machine.peek(0x9FD0, 16)).toEqual([...ascii('LrexOS'), ...new Array<number>(10).fill(0)]);
    expect(machine.peek(0x9FCF, 1)).toEqual([GUARD]);
  });

  it('uname は、48 バイトを 0 で埋めて、名前・版・CPU の 3 つの文字列を置く（SC-08。要件 SYS-08）', () => {
    const machine = new LrexMachine();
    machine.poke(RECORD, new Array<number>(50).fill(GUARD));
    expect(sys(machine, [sysargs(SYS.UNAME, RECORD + 1)])).toEqual([0]);
    const field = (text: string) => [...ascii(text), ...new Array<number>(16 - text.length).fill(0)];
    expect(machine.peek(RECORD, 50)).toEqual([GUARD, ...field('LrexOS'), ...field(VERSION), ...field('z80'), GUARD]);
  });

  it('結果の範囲がブロックと重なっても、動きは呼んだ時の引数で決まる（奇数の番地を含む。AB-03）', () => {
    const machine = new LrexMachine();
    putFile(machine, '/f', pattern(16, 3));
    machine.poke(DATA, cstring('/f'));
    machine.poke(DATA_2, cstring('/'));
    // stat の結果（5 B）を、自分のブロックの 1 バイト目（番号の後ろ。奇数の番地）から置く
    machine.poke(BLOCK + 0x40, sysargs(SYS.STAT, DATA_2, BLOCK + 0x41));
    // read のバッファを、自分のブロックの先頭から 16 バイトに置く（後ろの close のブロックは 0x10 先）
    machine.poke(BLOCK, sysargs(SYS.OPEN, DATA, O.READ));
    machine.poke(BLOCK + 0x20, sysargs(SYS.READ, 3, BLOCK + 0x20, 16));
    machine.poke(BLOCK + 0x30, sysargs(SYS.CLOSE, 3));
    expect(callBlocks(machine, [BLOCK + 0x40, BLOCK, BLOCK + 0x20, BLOCK + 0x30])).toEqual([0, 3, 16, 0]);
    expect(machine.peek(BLOCK + 0x40, 6)).toEqual([SYS.STAT, LRX_TYPE.DIR, 0, 0, 0, 0]);
    expect(machine.peek(BLOCK + 0x20, 16)).toEqual([...pattern(16, 3)]);
    expect(machine.fs?.handles()).toEqual([]);
  });
});

describe('tty と Ctrl-C（syscall.md の 4・6 章。要件 CON-03、CON-05）', () => {
  it('FD 0 から 1 行を読む（エコーが出て、行は LF で終わる）。FD 1 と 2 へ書く', () => {
    const machine = new LrexMachine();
    machine.board.uart.receive(ascii('ab\r'));
    machine.poke(DATA, new Array<number>(8).fill(GUARD));
    machine.poke(DATA_2, ascii('x\ny\n'));
    const results = sys(machine, [
      sysargs(SYS.READ, 0, DATA, 8),
      sysargs(SYS.WRITE, 1, DATA_2, 2),
      sysargs(SYS.WRITE, 2, DATA_2 + 2, 2),
    ], { console: true });
    expect(results).toEqual([3, 2, 2]);
    expect(machine.peek(DATA, 4)).toEqual([...ascii('ab\n'), GUARD]);
    expect(machine.output.endsWith('ab\r\nx\r\ny\r\n')).toBe(true);
  });

  it('Break が来ていると、呼んだシステムコールを実行せず、受信を捨て、^C を出して -EINTR で終わる（SC-16）', () => {
    const machine = new LrexMachine();
    machine.poke(DATA, ascii('ok\n'));
    machine.poke(BLOCK, sysargs(SYS.WRITE, 1, DATA, 3));
    for (const block of [BLOCK, 0x0000]) { // Break は、ブロックの範囲の検査より先
      machine.board.uart.receive(ascii('xyz'));
      machine.board.uart.sendBreak();
      const run = start(machine, code(ld.hl(block), rst08, halt), { console: true });
      expect(run.value).toBe(-errno('EINTR'));
      expect(run.output).toBe('^C\r\n');
      const uart = machine.board.uart.getState();
      expect(uart.rxCount).toBe(0);
      expect(uart.breakDetected).toBe(false);
    }
    // Break が無ければ、同じブロックで書ける
    expect(sys(machine, [sysargs(SYS.WRITE, 1, DATA, 3)], { console: true })).toEqual([3]);
  });
});
