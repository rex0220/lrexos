// C のアプリ（crt0・libc・SDCC の補助関数）の ABI を、Z80 で動かして確かめる（Phase 3 Step 3）。
//
// 確認用のアプリ（tests/z80/apps/）は、本物の crt0 と libc にリンクしたもの（make test-apps）。HostFS の /bin に置き、
// シェルの行で動かす。アプリが記録した値は、終わった後のアプリの領域を、.noi の記号の番地で読む
// （アプリの領域の中身は、終わった後も残る。docs/abi-z80.md の 4.2）。
// 補助関数は、アプリの C の式の結果に加えて、.noi の番地の補助関数を LrexMachine.call で直接呼んで、値の表で
// 確かめる（call は、呼ぶたびに IX が保たれることと、戻った SP を確かめる）。
//
// docs/abi-z80.md の 2.1・4 章・5.2・7 章・10 章、docs/executable-format.md の EF-05、docs/syscall.md の 7.3。
// docs/architecture.md の 6.1。要件 EXE-04、EXE-05、SYS-07、GEN-03、TST-01（ABI）。
import { describe, expect, it } from 'vitest';
import { cApp } from './apps';
import { cstring, fsWithPrograms } from './lrx';
import { LrexMachine, PROMPT, lf } from './machine';

const abi = cApp('test-apps', 'abi');
const arith = cApp('test-apps', 'arith');
const example = cApp('test-apps', 'example');

const GUARD = 0xee;

function boot(): LrexMachine {
  return new LrexMachine({
    hostFs: fsWithPrograms({ '/bin/abi': abi.lrx, '/bin/arith': arith.lrx, '/bin/example': example.lrx }),
  });
}

/** 1 行を打って、エコーの後に出たもの（コマンドの出力と、次のプロンプト）を返す。 */
function run(machine: LrexMachine, text: string): string {
  const output = machine.line(text);
  expect(output.startsWith(`${text}\n`)).toBe(true);
  return output.slice(text.length + 1);
}

function u16(machine: LrexMachine, address: number): number {
  const [low = 0, high = 0] = machine.peek(address, 2);
  return low | (high << 8);
}

function s16(value: number): number {
  return ((value & 0xffff) ^ 0x8000) - 0x8000;
}

function s8(value: number): number {
  return ((value & 0xff) ^ 0x80) - 0x80;
}

/** 行を打ち、PC が stops のどれかに着くたびに onStop を呼びながら、入力待ちまで動かす。エコーの後の出力を返す。 */
function runWithStops(machine: LrexMachine, text: string, stops: readonly number[], onStop: (pc: number) => void): string {
  machine.board.uart.receive(Array.from(`${text}\r`, (c) => c.charCodeAt(0)));
  const whole = lf(machine.runStopping(stops, onStop).text);
  expect(whole.startsWith(`${text}\n`)).toBe(true);
  return whole.slice(text.length + 1);
}

/** 行を打ち、program_exit に着いた時の HL（終了の値）と、エコーの後の出力を返す。 */
function runWithStatus(machine: LrexMachine, text: string): { output: string; status: number | undefined } {
  const programExit = machine.symbol('_program_exit');
  let status: number | undefined;
  const output = runWithStops(machine, text, [programExit], () => {
    const state = machine.board.cpu.getState();
    status = s16((state.H << 8) | state.L);
  });
  return { output, status };
}

describe('入口（docs/abi-z80.md の 4.1・4.3。要件 EXE-04）', () => {
  it('main に入る時: HL = argc、DE = argv、SP は 0x9EFE で、(SP) は main_returned（crt0 が HL・DE・SP を保つ）', () => {
    const machine = boot();
    const main = abi.symbol('_main');
    const seen: { hl: number; de: number; sp: number; top: number }[] = [];
    const output = runWithStops(machine, 'abi a "b c"', [main], () => {
      const state = machine.board.cpu.getState();
      seen.push({ hl: (state.H << 8) | state.L, de: (state.D << 8) | state.E, sp: state.SP, top: u16(machine, state.SP) });
    });
    expect(output).toBe(PROMPT);
    expect(seen).toEqual([{ hl: 3, de: 0x9f00, sp: 0x9efe, top: machine.symbol('main_returned') }]);
    // 入口は _CODE の先頭（0x0100）の crt0。初期値つきの変数があるので、写してから main へ飛ぶ
    expect(abi.symbol('_start')).toBe(0x0100);
    expect(abi.symbol('l__INITIALIZER')).toBeGreaterThan(0);
  });

  it('program_start と crt0 は、渡すと決めていないレジスタに残っている値によらない', () => {
    // 初期値つきの変数が無く、ほかの変数はあるアプリ（写す長さが 0 なのに写すと、変数もコードも壊れる）
    expect(arith.symbol('l__INITIALIZER')).toBe(0);
    expect(arith.symbol('s__INITIALIZED')).toBeGreaterThan(arith.symbol('s__INITIALIZER'));
    const machine = boot();
    const seen: { hl: number; de: number; sp: number }[] = [];
    const start = machine.symbol('_program_start');
    const entry = arith.symbol('_start');
    const output = runWithStops(machine, 'arith a b', [start, entry, arith.symbol('_main')], (pc) => {
      const state = machine.board.cpu.getState();
      if (pc === start) {
        // 引数は HL だけ。IX は、呼んだ側の値として保つので変えない
        machine.board.cpu.setState({ A: 0xa5, F: 0xff, B: 0xa5, C: 0xa5, D: 0xa5, E: 0xa5, IY: 0xa5a5 });
      } else if (pc === entry) {
        machine.board.cpu.setState({ A: 0xa5, F: 0xff, B: 0xa5, C: 0xa5, IX: 0xa5a5, IY: 0xa5a5 });
      } else {
        seen.push({ hl: (state.H << 8) | state.L, de: (state.D << 8) | state.E, sp: state.SP });
      }
    });
    expect(seen).toEqual([{ hl: 3, de: 0x9f00, sp: 0x9efe }]);
    expect(output).toBe(PROMPT);
    expect(machine.peek(arith.symbol('_res_done'), 1)).toEqual([1]);
  });

  it('main が受け取った argc・argv: argv[0] は打った名前、argv[argc] は NULL', () => {
    const machine = boot();
    expect(run(machine, '/bin/abi a "b c" \'\'')).toBe(PROMPT);
    expect(u16(machine, abi.symbol('_rec_argc'))).toBe(4);
    const argv = u16(machine, abi.symbol('_rec_argv'));
    expect(argv).toBe(0x9f00);
    const strings = ['/bin/abi', 'a', 'b c', ''];
    strings.forEach((text, index) => {
      const at = u16(machine, argv + 2 * index);
      expect(machine.peek(at, text.length + 1), text).toEqual(cstring(text));
    });
    expect(u16(machine, argv + 2 * strings.length)).toBe(0);
  });

  it('BSS は入口で 0、初期値つきの変数は入口で初期値（アプリの領域が汚れていても、2 回目の実行でも。EF-05）', () => {
    const machine = boot();
    machine.poke(0x0100, new Array<number>(0xa000 - 0x0100).fill(GUARD));
    for (let round = 1; round <= 2; round++) {
      expect(run(machine, 'abi'), `round ${round}`).toBe(PROMPT);
      expect(machine.peek(abi.symbol('_rec_was_done'), 1), `round ${round}`).toEqual([0]);
      expect(machine.peek(abi.symbol('_rec_bss_zero'), 1), `round ${round}`).toEqual([1]);
      expect(u16(machine, abi.symbol('_rec_init_value')), `round ${round}`).toBe(0x1234);
      expect(machine.peek(abi.symbol('_rec_init_text'), 5), `round ${round}`).toEqual(cstring('init'));
      expect(machine.peek(abi.symbol('_rec_init_long'), 4), `round ${round}`).toEqual([0x78, 0x56, 0x34, 0x12]);
      expect(u16(machine, abi.symbol('_rec_indirect')), `round ${round}`).toBe(42); // 初期値の関数の番地で呼べた
      // アプリは、終わる前に書き換えた（次の回の入口の値が、ローダーと crt0 で戻ることを確かめる）
      expect(machine.peek(abi.symbol('_bss_area'), 64), `round ${round}`).toEqual(new Array<number>(64).fill(0xa5));
      expect(u16(machine, abi.symbol('_init_value')), `round ${round}`).toBe(0x5678);
      expect(machine.peek(abi.symbol('_init_text'), 5), `round ${round}`).toEqual(cstring('used'));
      expect(machine.peek(abi.symbol('_rec_done'), 1), `round ${round}`).toEqual([1]);
    }
  });

  it('初期値は、イメージの中（_INITIALIZER）から、BSS の中（_INITIALIZED）へ写す（executable-format.md の 6.1）', () => {
    const initializer = abi.symbol('s__INITIALIZER');
    const initialized = abi.symbol('s__INITIALIZED');
    expect(abi.symbol('l__INITIALIZER')).toBe(abi.symbol('l__INITIALIZED'));
    expect(initializer).toBeLessThan(abi.symbol('s__DATA'));
    expect(initialized).toBeGreaterThanOrEqual(abi.symbol('s__DATA'));
    expect(abi.symbol('l__GSINIT')).toBe(0);
    expect(abi.symbol('l__GSFINAL')).toBe(0);
  });
});

describe('終わり方（docs/abi-z80.md の 4.2。要件 EXE-05。docs/syscall.md の SC-05）', () => {
  it.each([
    ['abi', 0],
    ['abi return 7', 7],
    ['abi return 300', 44],
    ['abi return -1', 255],
    ['abi return 256', 0],
    ['abi exit 0', 0],
    ['abi exit 7', 7],
    ['abi exit 300', 44],
    ['abi exit 256', 0],
    ['abi exit -1', 255],
    ['example', 0],
  ])('%s の終了の値は %i（main の return と exit の値の下位 8 ビット）', (line, expected) => {
    const machine = boot();
    const { output, status } = runWithStatus(machine, line);
    expect(status).toBe(expected);
    expect(output).toBe(line === 'example' ? `Hello, LrexOS!\n${PROMPT}` : PROMPT);
    expect(u16(machine, machine.symbol('_kernel_sp'))).toBe(0);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('exit は、システムコールが戻っても、呼んだ側へ戻らない（docs/syscall.md の 7.2）', () => {
    const machine = boot();
    expect(run(machine, 'abi exit 3')).toBe(PROMPT); // アプリのイメージを、アプリの領域に置く（終わった後も残る）
    const exit = abi.symbol('_exit');
    // _exit の次の C の記号（s__・l__ の領域の記号は除く）までが、_exit の中
    const end = Math.min(...[...abi.symbols].filter(([name, at]) => name.startsWith('_') && at > exit).map(([, at]) => at));
    machine.poke(0x0008, [0xc9]); // RST 08h を ret にして、システムコールが戻った場合を作る
    expect(() => machine.call(exit, { hl: 3 }, { limit: 100_000 })).toThrow(/did not return/);
    expect(machine.board.cpu.pc).toBeGreaterThanOrEqual(exit);
    expect(machine.board.cpu.pc).toBeLessThan(end);
  });
});

describe('型の大きさと位置（docs/abi-z80.md の 2.1、docs/syscall.md の 2.3）', () => {
  it('sizeof と offsetof が ABI v1 の表のとおり。char は符号なし', () => {
    const machine = boot();
    expect(run(machine, 'abi')).toBe(PROMPT);
    const expected = [
      1, 2, 2, 4, 8, 2, 2, 2, // char・short・int・long・long long・データのポインタ・関数のポインタ・size_t
      5, 1, // lrx_stat_t と size の位置
      69, 1, 5, // lrx_dirent_t と size・name の位置
      48, 16, 32, // lrx_utsname_t と release・machine の位置
      7, 1, 3, 5, // lrx_sysargs_t と a0・a1・a2 の位置
    ];
    expect(machine.peek(abi.symbol('_rec_types'), expected.length)).toEqual(expected);
    expect(u16(machine, abi.symbol('_rec_char_value'))).toBe(255);
  });
});

describe('構造体の代入と関数のポインタ（___memcpy・___sdcc_call_iy。docs/abi-z80.md の 7.1）', () => {
  it('69 バイトの構造体の代入と、関数のポインタを通した呼び出しが動く', () => {
    expect(abi.symbols.has('___memcpy')).toBe(true);
    expect(abi.symbols.has('___sdcc_call_iy')).toBe(true);
    const machine = boot();
    expect(run(machine, 'abi')).toBe(PROMPT);
    expect(machine.peek(abi.symbol('_rec_struct_copy'), 1)).toEqual([1]);
    expect(u16(machine, abi.symbol('_rec_indirect'))).toBe(42);
  });

  // OS（arch/z80/helpers.s）とアプリ（libc/arch/z80/）は、同じ約束の補助関数を別々に持つ。今の OS の C は、どちらも
  // 呼ばないので、直接呼んで確かめる
  it.each(['OS', 'アプリ'])('%s の ___memcpy を直接呼ぶ: 長さ 0・1・255・256・257。A に残っている値によらず、ちょうどその長さを写す', (owner) => {
    const machine = boot();
    run(machine, 'abi'); // アプリの補助関数は、終わった後もアプリの領域に残る
    const entry = owner === 'OS' ? machine.symbol('___memcpy') : abi.symbol('___memcpy');
    const from = Uint8Array.from({ length: 300 }, (_, index) => (index * 7 + 1) & 0xff);
    for (const length of [0, 1, 255, 256, 257]) {
      for (const a of [0x00, 0xff]) {
        machine.poke(0x5000, from);
        machine.poke(0x6000, new Array<number>(300).fill(GUARD));
        const result = machine.call(entry, { a, hl: 0x6000, de: 0x5000, stack: [[length & 0xff, length >> 8]] });
        expect(result.de).toBe(0x6000);
        expect(machine.peek(0x6000, 300)).toEqual([...from.slice(0, length), ...new Array<number>(300 - length).fill(GUARD)]);
      }
    }
  });

  it.each(['OS', 'アプリ'])('%s の ___sdcc_call_iy は、IY の番地へ、引数のレジスタを変えずに飛ぶ', (owner) => {
    const machine = boot();
    run(machine, 'abi');
    const entry = owner === 'OS' ? machine.symbol('___sdcc_call_iy') : abi.symbol('___sdcc_call_iy');
    machine.poke(0x5000, [0xfd, 0x21, 0x00, 0x51, 0xc3, entry & 0xff, entry >> 8]); // LD IY,0x5100 / JP ___sdcc_call_iy
    machine.poke(0x5100, [0x19, 0xeb, 0xc9]); // ADD HL,DE / EX DE,HL / RET
    expect(machine.call(0x5000, { hl: 0x1234, de: 0x0101 }).de).toBe(0x1335);
  });
});

describe('lrx_syscall（docs/abi-z80.md の 5.2・10 章。AB-02）', () => {
  it('CALL の直前の SP から数えて、アプリのスタックを 4 バイトだけ使う。その下は書かない。結果は DE', () => {
    const machine = boot();
    const entry = abi.symbol('_lrx_syscall');
    let beforeCall = -1;
    let atRst = -1;
    let afterRst = -1;
    let result = -1;
    const output = runWithStops(machine, 'abi write hi', [entry, 0x0008, entry + 1], (pc) => {
      const state = machine.board.cpu.getState();
      if (pc === entry && beforeCall < 0) {
        beforeCall = state.SP + 2; // CALL が積んだ戻り先の上
      } else if (pc === 0x0008 && atRst < 0) {
        atRst = state.SP;
        // RST の戻り先より下を埋めておく（システムコールの間に、アプリのスタックを使わないことを見る）
        machine.poke(atRst - 64, new Array<number>(64).fill(0x5a));
      } else if (pc === entry + 1 && afterRst < 0) {
        afterRst = state.SP;
        result = s16((state.D << 8) | state.E);
        expect(machine.peek(atRst - 64, 64)).toEqual(new Array<number>(64).fill(0x5a));
      }
    });
    expect(output).toBe(`hi\n${PROMPT}`);
    expect(atRst).toBe(beforeCall - 4);
    expect(afterRst).toBe(beforeCall - 2); // RST から戻った（次は ret）
    expect(result).toBe(2); // write(1, "hi", 2)
    expect(u16(machine, abi.symbol('_rec_write'))).toBe(2);
  });
});

describe('計画 16.3 の例（要件 SYS-07。docs/syscall.md の 7.3、docs/abi-z80.md の AB-07）', () => {
  it('書き換えずにビルドした例が、そのまま動く', () => {
    const machine = boot();
    expect(run(machine, 'example')).toBe(`Hello, LrexOS!\n${PROMPT}`);
    expect(run(machine, 'example a b')).toBe(`Hello, LrexOS!\n${PROMPT}`);
  });
});

// ---- 補助関数（docs/abi-z80.md の 7 章。AB-06）----

type Signedness = 's' | 'u';

/** 8 ビットか 16 ビットの値を、C の決まりで int に広げる。 */
function widen(value: number, bits: 8 | 16, signedness: Signedness): number {
  if (signedness === 'u') {
    return value & (bits === 8 ? 0xff : 0xffff);
  }
  return bits === 8 ? s8(value) : s16(value);
}

type Operation = 'mul' | 'div' | 'mod';

/** C の結果（int の 16 ビット。割り算は 0 の方へ切り捨て、余りの符号は左と同じ）。right は 0 でないこと。 */
function cResult(operation: Operation, left: number, right: number, unsigned: boolean): number {
  if (operation === 'mul') {
    return Math.imul(left, right) & 0xffff;
  }
  if (unsigned) {
    const l = left & 0xffff;
    const r = right & 0xffff;
    return (operation === 'div' ? Math.floor(l / r) : l % r) & 0xffff;
  }
  const quotient = Math.trunc(left / right);
  return (operation === 'div' ? quotient : left - right * quotient) & 0xffff;
}

interface Helper {
  readonly symbol: string;
  readonly operation: Operation;
  readonly bits: 8 | 16;
  /** 左と右の符号の有無（16 ビットの div・mod は、名前の u・s。mul は符号に関わらない）。 */
  readonly left: Signedness;
  readonly right: Signedness;
}

const HELPERS: readonly Helper[] = [
  { symbol: '__mulint', operation: 'mul', bits: 16, left: 's', right: 's' },
  { symbol: '__divuint', operation: 'div', bits: 16, left: 'u', right: 'u' },
  { symbol: '__moduint', operation: 'mod', bits: 16, left: 'u', right: 'u' },
  { symbol: '__divsint', operation: 'div', bits: 16, left: 's', right: 's' },
  { symbol: '__modsint', operation: 'mod', bits: 16, left: 's', right: 's' },
  { symbol: '__mulschar', operation: 'mul', bits: 8, left: 's', right: 's' },
  { symbol: '__mulsuchar', operation: 'mul', bits: 8, left: 's', right: 'u' },
  { symbol: '__muluschar', operation: 'mul', bits: 8, left: 'u', right: 's' },
  { symbol: '__divuchar', operation: 'div', bits: 8, left: 'u', right: 'u' },
  { symbol: '__divschar', operation: 'div', bits: 8, left: 's', right: 's' },
  { symbol: '__divsuchar', operation: 'div', bits: 8, left: 's', right: 'u' },
  { symbol: '__divuschar', operation: 'div', bits: 8, left: 'u', right: 's' },
  { symbol: '__moduchar', operation: 'mod', bits: 8, left: 'u', right: 'u' },
  { symbol: '__modschar', operation: 'mod', bits: 8, left: 's', right: 's' },
  { symbol: '__modsuchar', operation: 'mod', bits: 8, left: 's', right: 'u' },
  { symbol: '__moduschar', operation: 'mod', bits: 8, left: 'u', right: 's' },
];

/** 補助関数の C の結果。8 ビットは int に広げてから計算する（符号の混じった組は、符号付きの int になる）。 */
function expected(helper: Helper, left: number, right: number): number {
  const l = widen(left, helper.bits, helper.left);
  const r = widen(right, helper.bits, helper.right);
  const unsigned = helper.bits === 16 && helper.left === 'u';
  return cResult(helper.operation, l, r, unsigned);
}

describe('補助関数を C の式から使う（arith。docs/abi-z80.md の 7.1・10 章）', () => {
  it('16 個の補助関数がリンクされ、C の式の結果が C の決まりの値になる', () => {
    for (const helper of HELPERS) {
      expect(arith.symbols.has(helper.symbol), helper.symbol).toBe(true);
    }
    const machine = boot();
    expect(run(machine, 'arith')).toBe(PROMPT);
    expect(machine.peek(arith.symbol('_res_done'), 1)).toEqual([1]);
    const PAIRS = 12;
    /** 入力の表（記号、1 つの値のバイト数、組の並び方）から、i 番目の組を読む。 */
    const pairs = (bits: 8 | 16, table: string): [number, number][] =>
      Array.from({ length: PAIRS }, (_, index) => {
        const size = bits / 8;
        const at = arith.symbol(table) + index * 2 * size;
        const read = (address: number) => (size === 1 ? (machine.peek(address, 1)[0] ?? 0) : u16(machine, address));
        return [read(at), read(at + size)];
      });
    const split = (bits: 8, leftTable: string, rightTable: string): [number, number][] =>
      Array.from({ length: PAIRS }, (_, index) => [
        machine.peek(arith.symbol(leftTable) + index, 1)[0] ?? 0,
        machine.peek(arith.symbol(rightTable) + index, 1)[0] ?? 0,
      ]);
    const inputs: Record<string, [number, number][]> = {
      int: pairs(16, '_int_pairs'),
      uint: pairs(16, '_uint_pairs'),
      schar: pairs(8, '_schar_pairs'),
      uchar: pairs(8, '_uchar_pairs'),
      su: split(8, '_su_left', '_su_right'),
      us: split(8, '_us_left', '_us_right'),
    };
    const source: Record<string, string> = {
      __mulint: 'int',
      __divuint: 'uint',
      __moduint: 'uint',
      __divsint: 'int',
      __modsint: 'int',
      __mulschar: 'schar',
      __mulsuchar: 'su',
      __muluschar: 'us',
      __divuchar: 'uchar',
      __divschar: 'schar',
      __divsuchar: 'su',
      __divuschar: 'us',
      __moduchar: 'uchar',
      __modschar: 'schar',
      __modsuchar: 'su',
      __moduschar: 'us',
    };
    let checked = 0;
    for (const helper of HELPERS) {
      const table = inputs[source[helper.symbol] ?? ''] ?? [];
      const results = arith.symbol(`_res_${helper.symbol.slice(2)}`);
      table.forEach(([left, right], index) => {
        const want = expected(helper, left, right);
        expect(u16(machine, results + 2 * index), `${helper.symbol}(${left}, ${right})`).toBe(want);
        checked++;
      });
    }
    expect(checked).toBe(16 * PAIRS);
  });
});

describe('補助関数を直接呼ぶ（値の表。IX が保たれる。0 で割っても戻る。docs/abi-z80.md の 7.2・10 章）', () => {
  const V16 = [0, 1, 2, 3, 7, 10, 255, 256, 1000, 0x1234, 0x7ffe, 0x7fff, 0x8000, 0x8001, 0xff00, 0xfffe, 0xffff];
  const V8 = [0, 1, 2, 3, 7, 10, 0x7e, 0x7f, 0x80, 0x81, 0xf9, 0xfe, 0xff];

  /** arith を動かして、補助関数をアプリの領域に置いた machine。 */
  function loaded(): LrexMachine {
    const machine = boot();
    expect(run(machine, 'arith')).toBe(PROMPT);
    return machine;
  }

  it.each(HELPERS.map((helper) => [helper.symbol, helper] as const))('%s', (_, helper) => {
    const machine = loaded();
    const address = arith.symbol(helper.symbol);
    const values = helper.bits === 16 ? V16 : V8;
    for (const left of values) {
      for (const right of values) {
        // 8 ビットは A と L で渡す。H・D・E には、使ってはいけない値を置く
        const args = helper.bits === 16 ? { hl: left, de: right } : { a: left, hl: 0xa500 | right, de: 0x5aa5 };
        const result = machine.call(address, args);
        const label = `${helper.symbol}(0x${left.toString(16)}, 0x${right.toString(16)})`;
        const divisor = widen(right, helper.bits, helper.right);
        if (helper.operation !== 'mul' && divisor === 0) {
          continue; // 0 で割る: 結果は決めない。戻って、IX と SP が保たれたこと（call が確かめる）だけを見る
        }
        expect(result.de, label).toBe(expected(helper, left, right));
      }
    }
  });

  it('-32768 ÷ -1 は、止まらずに -32768 を返す（C では決まっていない）', () => {
    const machine = loaded();
    expect(machine.call(arith.symbol('__divsint'), { hl: 0x8000, de: 0xffff }).de).toBe(0x8000);
    expect(machine.call(arith.symbol('__modsint'), { hl: 0x8000, de: 0xffff }).de).toBe(0);
  });
});
