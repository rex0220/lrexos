// grep・wc・head・hexdump を、シェルの行で動かして確かめる（Phase 4 Step 4）。
//
// コマンドは make apps が作った build/bin/*.lrx を、HostFS の /bin に置いて使う。出力のバイトを比べるときは、
// 標準出力をファイル（/home/out）に向ける（エラーの文は FD 2 のコンソールに出る）。終了の値は、program_exit に
// 着いた時の HL で見る（tests/z80/commands.ts）。
// 試験用のデバイス（docs/syscall.md の 10 章）は、アプリの libc の read の入口で作る: 求める長さ（スタックの
// 3 つ目の引数）を縮めて、1 回の read が返す長さを変え、決めたバイトの数を読ませた後の read を、呼ばずに EIO に
// する（docs/architecture.md の 6.1）。開いたファイルは、open の入口で、渡されたパスを集めて確かめる。
//
// docs/syscall.md の 7.2（SC-23）、8 章（入力の読み方、SC-21、SC-24〜SC-28）と 10 章（grep・wc・head・hexdump、
// 4 本の出力のエラー、引数の誤り）、要件 8.2、CMD-03、ERR-03、FS-05、DEV-02。
import { describe, expect, it } from 'vitest';
import type { CApp } from './apps';
import { cApp } from './apps';
import { bytes, failAt, fillFs, readFile, recordHl, returnNow, runWithStatus, send } from './commands';
import { fsWithPrograms } from './lrx';
import { LrexMachine } from './machine';
import type { HostFs } from '@z80-lens/hostfs';

const grep = cApp('bin', 'grep');
const wc = cApp('bin', 'wc');
const head = cApp('bin', 'head');
const hexdump = cApp('bin', 'hexdump');
const cat = cApp('bin', 'cat');
const EIO = -5;
const ENOSPC = -28;
const HOME = 'lrex:/home$ ';

/** /bin に 4 本と cat を置き、/tmp と files を持つ HostFS（/home/readme.txt は "hi\n"）。 */
function fsWith(files: Readonly<Record<string, ArrayLike<number>>> = {}): HostFs {
  return fsWithPrograms(
    { '/bin/grep': grep.lrx, '/bin/wc': wc.lrx, '/bin/head': head.lrx, '/bin/hexdump': hexdump.lrx, '/bin/cat': cat.lrx, ...files },
    ['/tmp'],
  );
}

/** 起動して、カレントディレクトリを /home にする。 */
function bootHome(fs: HostFs): LrexMachine {
  const machine = new LrexMachine({ hostFs: fs });
  expect(machine.line('cd /home')).toBe(`cd /home\n${HOME}`);
  return machine;
}

/** 1 文字を 1 バイトにする（0〜255。UTF-8 にしない）。 */
function latin1(text: string): Uint8Array {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

function joined(...parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

/** アドレスから NUL までの文字列。 */
function cString(machine: LrexMachine, address: number): string {
  let text = '';
  for (let at = address; ; at = (at + 1) & 0xffff) {
    const [value = 0] = machine.peek(at, 1);
    if (value === 0) {
      return text;
    }
    text += String.fromCharCode(value);
  }
}

/** アプリが open に渡したパスを集める。 */
function openedPaths(machine: LrexMachine, app: CApp) {
  const paths: string[] = [];
  const hooks = new Map([
    [
      app.symbol('_open'),
      () => {
        const state = machine.board.cpu.getState();
        paths.push(cString(machine, (state.H << 8) | state.L));
      },
    ],
  ]);
  return { hooks, paths };
}

/**
 * 試験用のデバイス。アプリの read の入口で、求める長さを chunk バイトまでに縮める。failAfter を決めれば、
 * 合わせて failAfter バイトを読ませた後の read を 1 回だけ、呼ばずに EIO で返す（それまでに読む入力は、
 * 求めた長さの分が必ずあること）。
 */
function readDevice(machine: LrexMachine, app: CApp, options: { chunk?: number | undefined; failAfter?: number }) {
  const seen = { reads: 0, delivered: 0, failed: false };
  const hooks = new Map([
    [
      app.symbol('_read'),
      () => {
        seen.reads++;
        const state = machine.board.cpu.getState();
        const at = (state.SP + 2) & 0xffff; // 戻り先の後ろの、3 つ目の引数（長さ）
        const [low = 0, high = 0] = machine.peek(at, 2);
        let length = low | (high << 8);
        if (options.failAfter !== undefined && !seen.failed) {
          if (seen.delivered === options.failAfter) {
            seen.failed = true;
            returnNow(machine, '_read', EIO);
            return;
          }
          length = Math.min(length, options.failAfter - seen.delivered);
        }
        if (options.chunk !== undefined) {
          length = Math.min(length, options.chunk);
        }
        if (!seen.failed) {
          seen.delivered += length;
        }
        machine.poke(at, [length & 0xff, length >> 8]);
      },
    ],
  ]);
  return { hooks, seen };
}

/** アプリの read を、毎回、呼ばずに EIO で返す。 */
function failEveryRead(machine: LrexMachine, app: CApp): Map<number, () => void> {
  return new Map([[app.symbol('_read'), () => returnNow(machine, '_read', EIO)]]);
}

/** 2 つのフックをまとめる（番地が重ならないこと）。 */
function both(
  a: ReadonlyMap<number, () => void>,
  b: ReadonlyMap<number, () => void>,
): Map<number, () => void> {
  return new Map([...a, ...b]);
}

describe('数の関数（SC-23。Z80 の libc でも補助関数を呼ばない）', () => {
  it('wc・head・hexdump のリンクに、32 ビットの乗除算の補助関数が無い（docs/abi-z80.md AB-06）', () => {
    for (const app of [wc, head, hexdump]) {
      const names = [...app.symbols.keys()];
      expect(names.filter((name) => /^_+(mul|div|mod|rl|rr)/i.test(name))).toEqual([]);
    }
    expect(wc.symbols.has('_lrx_format_dec')).toBe(true);
    expect(head.symbols.has('_lrx_parse_dec')).toBe(true);
    expect(hexdump.symbols.has('_lrx_format_hex')).toBe(true);
  });
});

describe('grep（SC-25、SC-24。要件 8.2、CMD-03）', () => {
  const FRUIT = 'apple\nBanana\ncherry'; // 最後の行は LF で終わらない

  it('一致・不一致・エラーの終了コード（0・1・2）。大文字と小文字を区別し、LF で終わらない最後の行に LF を付ける', () => {
    const machine = bootHome(fsWith({ '/home/a': bytes(FRUIT) }));
    expect(runWithStatus(machine, 'grep an a')).toEqual({ output: `Banana\n${HOME}`, status: 0 });
    expect(runWithStatus(machine, 'grep x a')).toEqual({ output: HOME, status: 1 });
    expect(runWithStatus(machine, 'grep AN a')).toEqual({ output: HOME, status: 1 });
    expect(runWithStatus(machine, 'grep B a')).toEqual({ output: `Banana\n${HOME}`, status: 0 });
    expect(runWithStatus(machine, 'grep rry a')).toEqual({ output: `cherry\n${HOME}`, status: 0 });
    expect(runWithStatus(machine, 'grep a missing')).toEqual({ output: `grep: No such file or directory\n${HOME}`, status: 2 });
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('空の文字列は、どの行にも一致する（空の行も）。NUL も、ただのバイトとして比べる', () => {
    const fs = fsWith({ '/home/b': bytes('banana\n\nAPPLE\n'), '/home/n': latin1('a\0b\nab\n\0\n') });
    const machine = bootHome(fs);
    expect(runWithStatus(machine, 'grep "" b')).toEqual({ output: `banana\n\nAPPLE\n${HOME}`, status: 0 });
    expect(runWithStatus(machine, 'grep b n > out')).toEqual({ output: HOME, status: 0 });
    expect(readFile(fs, '/home/out')).toEqual(latin1('a\0b\nab\n'));
    expect(runWithStatus(machine, 'grep ab n > out')).toEqual({ output: HOME, status: 0 });
    expect(readFile(fs, '/home/out')).toEqual(latin1('ab\n'));
    expect(runWithStatus(machine, 'grep "" n > out')).toEqual({ output: HOME, status: 0 });
    expect(readFile(fs, '/home/out')).toEqual(latin1('a\0b\nab\n\0\n'));
  });

  it('LF で終わらない最後の行は、1 文字でも調べ、前の行より短くても LF を付ける', () => {
    const machine = bootHome(fsWith({ '/home/one': bytes('b\na'), '/home/short': bytes('longer\nab') }));
    expect(runWithStatus(machine, 'grep a one')).toEqual({ output: `a\n${HOME}`, status: 0 });
    expect(runWithStatus(machine, 'grep a short')).toEqual({ output: `ab\n${HOME}`, status: 0 });
  });

  it('ファイルの引数が無ければ、tty を Ctrl-D（EOF）まで 1 回だけ読む。FD 0 は閉じない', () => {
    const machine = bootHome(fsWith());
    const closes = recordHl(machine, grep, '_close');
    expect(send(machine, 'grep an\r', closes.hooks)).toEqual({ output: 'grep an\n', status: undefined });
    expect(send(machine, 'banana\r', closes.hooks)).toEqual({ output: 'banana\nbanana\n', status: undefined });
    expect(send(machine, 'cherry\r', closes.hooks)).toEqual({ output: 'cherry\n', status: undefined });
    expect(send(machine, '\x04', closes.hooks)).toEqual({ output: HOME, status: 0 });
    expect(closes.values).toEqual([]);
  });

  it('入力の close が失敗したら、その文を出して続け、2 で終わる。出力のエラーの後は閉じない', () => {
    const machine = bootHome(fsWith({ '/home/x': bytes('a\n'), '/home/y': bytes('a\n') }));
    const single = failAt(machine, grep, '_close', 1, EIO);
    expect(runWithStatus(machine, 'grep a x', single.hooks)).toEqual({ output: `a\ngrep: I/O error\n${HOME}`, status: 2 });
    expect(single.seen.count).toBe(1);
    const first = failAt(machine, grep, '_close', 1, EIO);
    expect(runWithStatus(machine, 'grep a x y', first.hooks)).toEqual({ output: `x:a\ngrep: I/O error\ny:a\n${HOME}`, status: 2 });
    expect(first.seen.count).toBe(2);
    const closes = recordHl(machine, grep, '_close');
    expect(runWithStatus(machine, 'grep a x > /dev/led', closes.hooks)).toEqual({ output: `grep: Invalid argument\n${HOME}`, status: 2 });
    expect(closes.values).toEqual([]); // 開いたままの FD は、OS の後始末が閉じる
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('ファイルが 2 つ以上なら「名前:」を付ける（打たれたまま）。標準入力には付けない', () => {
    const machine = bootHome(fsWith({ '/home/a': bytes(FRUIT), '/home/b': bytes('banana\n\nAPPLE\n') }));
    expect(runWithStatus(machine, 'grep an a ./b')).toEqual({ output: `a:Banana\n./b:banana\n${HOME}`, status: 0 });
    expect(runWithStatus(machine, 'grep an /home/a')).toEqual({ output: `Banana\n${HOME}`, status: 0 });
    // cat a b は、a の最後の行と b の最初の行をつなぐ（cherrybanana）
    expect(runWithStatus(machine, 'cat a b | grep an')).toEqual({ output: `Banana\ncherrybanana\n${HOME}`, status: 0 });
    expect(runWithStatus(machine, 'cat a b | grep rryb')).toEqual({ output: `cherrybanana\n${HOME}`, status: 0 });
  });

  it('入力のエラーの後も、残りのファイルを調べて 2 で終わる（grep a x missing y の例）', () => {
    const machine = bootHome(fsWith({ '/home/x': bytes('a1\nb\n'), '/home/y': bytes('c\na2\n') }));
    expect(runWithStatus(machine, 'grep a x missing y')).toEqual({
      output: `x:a1\ngrep: No such file or directory\ny:a2\n${HOME}`,
      status: 2,
    });
    // 一致が無くても、エラーがあれば 2
    expect(runWithStatus(machine, 'grep q x missing')).toEqual({ output: `grep: No such file or directory\n${HOME}`, status: 2 });
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('読めなかったファイルも閉じる（6 つのファイルの read がすべて失敗しても、FD が足りなくならない）', () => {
    const machine = bootHome(fsWith({ '/home/x': bytes('a\n') }));
    expect(runWithStatus(machine, 'grep a x x x x x x', failEveryRead(machine, grep))).toEqual({
      output: `${'grep: I/O error\n'.repeat(6)}${HOME}`,
      status: 2,
    });
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('引数の誤り: 文字列が無ければ EINVAL で 2（何も開かず、読まない）。grep -v x は、x から -v を探す', () => {
    const machine = bootHome(fsWith({ '/home/x': bytes('a-v\nb\n') }));
    const opens = failAt(machine, grep, '_open', 0, 0);
    const reads = failAt(machine, grep, '_read', 0, 0);
    expect(runWithStatus(machine, 'grep', both(opens.hooks, reads.hooks))).toEqual({
      output: `grep: Invalid argument\n${HOME}`,
      status: 2,
    });
    expect([opens.seen.count, reads.seen.count]).toEqual([0, 0]);
    expect(runWithStatus(machine, 'grep -v x')).toEqual({ output: `a-v\n${HOME}`, status: 0 });
  });

  describe('1 行の長さ（先頭の 512 バイト）', () => {
    const fill = (length: number, at: number, text: string) => {
      const line = new Uint8Array(length).fill(0x2e); // '.'
      line.set(bytes(text), at);
      return line;
    };
    const LF = bytes('\n');
    // XY が、先頭の 512 バイトの中（511・512 バイトの行の終わりと、600 バイトの行の 510〜511）、境をまたぐ所
    // （513 バイトの行の終わりと、600 バイトの行の 511〜512）、外（600 バイトの行の 520〜521）にある行
    const lines = [
      fill(511, 509, 'XY'),
      fill(512, 510, 'XY'),
      fill(513, 511, 'XY'),
      fill(600, 510, 'XY'),
      fill(600, 511, 'XY'),
      fill(600, 520, 'XY'),
      fill(512, 0, 'XY'), // LF の無い最後の行（512 バイトちょうど）
    ];
    const data = joined(...lines.slice(0, -1).flatMap((line) => [line, LF]), lines[6]!);
    const expected = joined(lines[0]!, LF, lines[1]!, LF, lines[3]!, LF, lines[6]!, LF);

    it('先頭の 512 バイトの中の一致だけを見つけ、一致した長い行は全部出す。LF の無い 512 バイトの行に LF を付ける', () => {
      const fs = fsWith({ '/home/long': data });
      const machine = bootHome(fs);
      expect(runWithStatus(machine, 'grep XY long > out')).toEqual({ output: HOME, status: 0 });
      expect(readFile(fs, '/home/out')).toEqual(expected);
    });

    it.each([1, 256, undefined])('read が返す長さ（%s バイトずつ。undefined は一度に求めた分）によらず、出力が同じ', (chunk) => {
      const fs = fsWith({ '/home/long': data });
      const machine = bootHome(fs);
      const device = readDevice(machine, grep, { chunk });
      expect(runWithStatus(machine, 'grep XY long > out', device.hooks)).toEqual({ output: HOME, status: 0 });
      expect(readFile(fs, '/home/out')).toEqual(expected);
      expect(device.seen.reads).toBe(chunk === 1 ? data.length + 1 : chunk === 256 ? Math.ceil(data.length / 256) + 1 : Math.ceil(data.length / 512) + 1);
    });
  });

  describe('行の途中の入力のエラー（試験用のデバイス）', () => {
    // x は、先頭に a があって LF の無い 700 バイトの行、y は a と LF
    const x = joined(bytes('a'), new Uint8Array(699).fill(0x62));
    const files = { '/home/x': x, '/home/y': bytes('a\n') };

    it.each([
      [511, joined(bytes('y:a\n'))],
      [512, joined(bytes('x:'), x.slice(0, 512), bytes('\ny:a\n'))],
      [513, joined(bytes('x:'), x.slice(0, 513), bytes('\ny:a\n'))],
      [600, joined(bytes('x:'), x.slice(0, 600), bytes('\ny:a\n'))],
    ])('x の %i バイトを読んだ直後に read が失敗すると、出力の全体がバイトの並びで決まる（2 で終わる）', (count, out) => {
      for (const chunk of [1, 256, undefined]) {
        const fs = fsWith(files);
        const machine = bootHome(fs);
        const device = readDevice(machine, grep, { chunk, failAfter: count });
        expect(runWithStatus(machine, 'grep a x y > out', device.hooks)).toEqual({ output: `grep: I/O error\n${HOME}`, status: 2 });
        expect(readFile(fs, '/home/out')).toEqual(out);
        expect(machine.fs?.handles()).toEqual([]); // 読めなかった x も閉じた
      }
    });

    it('LF を補う write が失敗したら、出力のエラーとして、その場で 2 で終わる（y を開かない）', () => {
      const fs = fsWith(files);
      const machine = bootHome(fs);
      const device = readDevice(machine, grep, { failAfter: 600 });
      const opens = openedPaths(machine, grep);
      // 書くのは "x"、":"、512 バイト、88 バイト、LF の順（読めなかった EIO と分けるため、LF の書き込みは ENOSPC にする）
      const writes = failAt(machine, grep, '_lrx_write_all', 5, ENOSPC);
      const hooks = new Map([...device.hooks, ...opens.hooks, ...writes.hooks]);
      expect(runWithStatus(machine, 'grep a x y > out', hooks)).toEqual({
        output: `grep: No space left on device\n${HOME}`,
        status: 2,
      });
      expect(opens.paths).toEqual(['x']);
      expect(readFile(fs, '/home/out')).toEqual(joined(bytes('x:'), x.slice(0, 600)));
    });
  });
});

describe('wc（SC-26。要件 8.2、FS-05）', () => {
  const row = (lines: number, words: number, size: number, name?: string) =>
    `${[lines, words, size].map((value) => String(value).padStart(7)).join(' ')}${name === undefined ? '' : ` ${name}`}\n`;

  it('空のファイル。LF で終わらない最後の行は、行の数に入らない', () => {
    const machine = bootHome(fsWith({ '/home/e': new Uint8Array(0), '/home/t': bytes('a b\nc') }));
    expect(runWithStatus(machine, 'wc e')).toEqual({ output: `${row(0, 0, 0, 'e')}${HOME}`, status: 0 });
    expect(runWithStatus(machine, 'wc t')).toEqual({ output: `${row(1, 3, 5, 't')}${HOME}`, status: 0 });
  });

  it('6 つの区切りの文字（空白・TAB・LF・VT・FF・CR）と、語の文字になる ASCII の外のバイトと制御文字', () => {
    const data = latin1(' a\tb\nc\vd\fe\rf  g\x80\xff\x00h\x1f \n\n\x7f');
    const machine = bootHome(fsWith({ '/home/s': data }));
    // 語: a・b・c・d・e・f・"g\x80\xff\0h\x1f"・"\x7f" の 8 つ。行: LF が 3 つ
    expect(runWithStatus(machine, 'wc s')).toEqual({ output: `${row(3, 8, data.length, 's')}${HOME}`, status: 0 });
  });

  it('語の途中かどうかは、ファイルごとに初めに戻す。2 つ以上なら合計の行（total）を出す', () => {
    const machine = bootHome(fsWith({ '/home/a': bytes('one two'), '/home/b': bytes('three\n') }));
    expect(runWithStatus(machine, 'wc a b')).toEqual({
      output: `${row(0, 2, 7, 'a')}${row(1, 1, 6, 'b')}${row(1, 3, 13, 'total')}${HOME}`,
      status: 0,
    });
    // 標準入力では、つないだ 1 つの並びになる（twothree が 1 語）。名前を出さない
    expect(runWithStatus(machine, 'cat a b | wc')).toEqual({ output: `${row(1, 2, 13)}${HOME}`, status: 0 });
  });

  it('read が 1 バイトずつ返しても同じ。標準入力は tty の Ctrl-D（EOF）まで数え、FD 0 は閉じない', () => {
    const machine = bootHome(fsWith({ '/home/t': bytes('a b\nc') }));
    const device = readDevice(machine, wc, { chunk: 1 });
    expect(runWithStatus(machine, 'wc t', device.hooks)).toEqual({ output: `${row(1, 3, 5, 't')}${HOME}`, status: 0 });
    expect(device.seen.reads).toBe(6);
    const closes = recordHl(machine, wc, '_close');
    expect(send(machine, 'wc\r', closes.hooks)).toEqual({ output: 'wc\n', status: undefined });
    expect(send(machine, 'one two\r', closes.hooks)).toEqual({ output: 'one two\n', status: undefined });
    expect(send(machine, '\x04', closes.hooks)).toEqual({ output: `${row(1, 2, 8)}${HOME}`, status: 0 });
    expect(closes.values).toEqual([]);
  });

  it('7 桁の数は幅のまま出す（1 MiB のファイル。要件 FS-05 の上限）', () => {
    const big = new Uint8Array(1024 * 1024).fill(0x61);
    big[100] = 0x0a;
    const machine = bootHome(fsWith({ '/home/big': big }));
    // 1 MiB を数えるのに、約 3.4 億 T ステートかかる（実測）
    expect(runWithStatus(machine, 'wc big', undefined, 600_000_000)).toEqual({
      output: `      1       2 1048576 big\n${HOME}`,
      status: 0,
    });
  }, 60_000);

  it('7 桁を超える数（8 桁と 10 桁）は、幅を広げて切らない（lrx_format_dec の入口で、値を差し替えて確かめる）', () => {
    // 8 桁の数は、1 MiB のファイルを 10 個以上数えると出るが、テストでは時間がかかりすぎる（1 MiB で約 3.4 億
    // T ステート）。数の 99 と 98 を、書く前に 12,345,678 と 4,294,967,295 に変える（value はスタックの 4 バイト）
    const machine = bootHome(fsWith({ '/home/f': new Uint8Array(99).fill(0x0a), '/home/g': new Uint8Array(98).fill(0x20) }));
    const swaps = new Map([
      [99, 12345678],
      [98, 4294967295],
    ]);
    const hooks = new Map([
      [
        wc.symbol('_lrx_format_dec'),
        () => {
          const at = (machine.board.cpu.getState().SP + 2) & 0xffff;
          const [b0 = 0, b1 = 0, b2 = 0, b3 = 0] = machine.peek(at, 4);
          const value = (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
          const swap = swaps.get(value);
          if (swap !== undefined) {
            machine.poke(at, [swap & 0xff, (swap >>> 8) & 0xff, (swap >>> 16) & 0xff, swap >>> 24]);
          }
        },
      ],
    ]);
    expect(runWithStatus(machine, 'wc f g', hooks)).toEqual({
      output: `12345678       0 12345678 f\n      0       0 4294967295 g\n12345678       0     197 total\n${HOME}`,
      status: 0,
    });
  });

  it('入力のエラー（開けない・読めない・閉じられない）は、その文を出して続け、1 で終わる。そのファイルは行も合計も無い', () => {
    const machine = bootHome(fsWith({ '/home/x': bytes('a\n'), '/home/y': bytes('b c\n') }));
    expect(runWithStatus(machine, 'wc x missing y')).toEqual({
      output: `${row(1, 1, 2, 'x')}wc: No such file or directory\n${row(1, 2, 4, 'y')}${row(2, 3, 6, 'total')}${HOME}`,
      status: 1,
    });
    // y の最初の read（x は 2 回: 2 バイトと 0）
    const reads = failAt(machine, wc, '_read', 3, EIO);
    expect(runWithStatus(machine, 'wc x y', reads.hooks)).toEqual({
      output: `${row(1, 1, 2, 'x')}wc: I/O error\n${row(1, 1, 2, 'total')}${HOME}`,
      status: 1,
    });
    // 読めなかったファイルも閉じる（6 つのファイルの read がすべて失敗しても、FD が足りなくならない）
    expect(runWithStatus(machine, 'wc x x x x x x', failEveryRead(machine, wc))).toEqual({
      output: `${'wc: I/O error\n'.repeat(6)}${row(0, 0, 0, 'total')}${HOME}`,
      status: 1,
    });
    // x の close（行は close の後に出すので、x の行も無い）
    const closes = failAt(machine, wc, '_close', 1, EIO);
    expect(runWithStatus(machine, 'wc x y', closes.hooks)).toEqual({
      output: `wc: I/O error\n${row(1, 2, 4, 'y')}${row(1, 2, 4, 'total')}${HOME}`,
      status: 1,
    });
    expect(machine.fs?.handles()).toEqual([]);
  });
});

describe('head（SC-27、SC-24。要件 8.2、DEV-02）', () => {
  const NUMBERS = Array.from({ length: 12 }, (_, index) => `${index + 1}\n`).join('');

  it('既定の 10 行。-n 0・-n 1・-n 32767。行数より短い入力', () => {
    const machine = bootHome(fsWith({ '/home/f': bytes(NUMBERS) }));
    expect(runWithStatus(machine, 'head f')).toEqual({ output: `${NUMBERS.split('\n').slice(0, 10).join('\n')}\n${HOME}`, status: 0 });
    expect(runWithStatus(machine, 'head -n 1 f')).toEqual({ output: `1\n${HOME}`, status: 0 });
    expect(runWithStatus(machine, 'head -n 0 f')).toEqual({ output: HOME, status: 0 });
    expect(runWithStatus(machine, 'head -n 32767 f')).toEqual({ output: `${NUMBERS}${HOME}`, status: 0 });
    expect(runWithStatus(machine, 'head -n 0 missing')).toEqual({ output: `head: No such file or directory\n${HOME}`, status: 1 });
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('read が 1 バイトずつ返しても、行数に届くまで読む', () => {
    const machine = bootHome(fsWith({ '/home/f': bytes(NUMBERS) }));
    const device = readDevice(machine, head, { chunk: 1 });
    expect(runWithStatus(machine, 'head -n 2 f', device.hooks)).toEqual({ output: `1\n2\n${HOME}`, status: 0 });
    expect(device.seen.reads).toBe(4);
  });

  it('-n 32767 は、32,767 行で止まる。1 KiB を超える行と、LF で終わらない最後の行は、そのまま出る', () => {
    const lines = new Uint8Array(32768).fill(0x0a);
    const longLine = joined(new Uint8Array(1500).fill(0x6c), bytes('\nb\nlast'));
    const fs = fsWith({ '/home/lines': lines, '/home/long': longLine });
    const machine = bootHome(fs);
    expect(runWithStatus(machine, 'head -n 32767 lines > out')).toEqual({ output: HOME, status: 0 });
    expect(readFile(fs, '/home/out')).toEqual(new Uint8Array(32767).fill(0x0a));
    expect(runWithStatus(machine, 'head -n 1 long > out')).toEqual({ output: HOME, status: 0 });
    expect(readFile(fs, '/home/out')).toEqual(longLine.slice(0, 1501));
    expect(runWithStatus(machine, 'head long > out')).toEqual({ output: HOME, status: 0 });
    expect(readFile(fs, '/home/out')).toEqual(longLine);
  });

  it('行数に届いたら、tty をそれ以上読まずに終わる。-n 0 では標準入力を読まない。FD 0 は閉じない', () => {
    const machine = bootHome(fsWith({ '/home/f': bytes(NUMBERS) }));
    const reads = failAt(machine, head, '_read', 0, 0);
    const closes = recordHl(machine, head, '_close');
    const hooks = both(reads.hooks, closes.hooks);
    expect(send(machine, 'head -n 2\r', hooks)).toEqual({ output: 'head -n 2\n', status: undefined });
    expect(send(machine, 'one\r', hooks)).toEqual({ output: 'one\none\n', status: undefined });
    expect(send(machine, 'two\r', hooks)).toEqual({ output: `two\ntwo\n${HOME}`, status: 0 });
    expect(reads.seen.count).toBe(2);
    expect(closes.values).toEqual([1]);
    expect(runWithStatus(machine, 'head -n 0', hooks)).toEqual({ output: HOME, status: 0 });
    expect(reads.seen.count).toBe(2);
    // 写す → 自分で開いた入力（FD 3）を閉じる → FD 1 を閉じる
    closes.values.length = 0;
    expect(runWithStatus(machine, 'head -n 1 f', hooks)).toEqual({ output: `1\n${HOME}`, status: 0 });
    expect(closes.values).toEqual([3, 1]);
    // 標準入力に向けたファイル（FD 0）も閉じない（パイプでは cat が同じ番地で動くので、フックは使わない）
    closes.values.length = 0;
    expect(runWithStatus(machine, 'head -n 1 < f', hooks)).toEqual({ output: `1\n${HOME}`, status: 0 });
    expect(closes.values).toEqual([1]);
  });

  it('入力の close が失敗したら、その文を出して 1 で終わり、FD 1 を閉じない。read の失敗も 1', () => {
    const machine = bootHome(fsWith({ '/home/f': bytes(NUMBERS) }));
    const closes = failAt(machine, head, '_close', 1, EIO);
    expect(runWithStatus(machine, 'head -n 1 f', closes.hooks)).toEqual({ output: `1\nhead: I/O error\n${HOME}`, status: 1 });
    expect(closes.seen.count).toBe(1);
    const reads = failAt(machine, head, '_read', 1, EIO);
    expect(runWithStatus(machine, 'head f', reads.hooks)).toEqual({ output: `head: I/O error\n${HOME}`, status: 1 });
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('/dev/led へ: 255（LF 無し）は LED に出て成功し、300（LF 無し）は FD 1 の close で Invalid argument', () => {
    const machine = bootHome(fsWith({ '/home/ok': bytes('255'), '/home/bad': bytes('300'), '/home/badlf': bytes('300\n7\n') }));
    expect(runWithStatus(machine, 'head ok > /dev/led')).toEqual({ output: HOME, status: 0 });
    expect(machine.board.leds.getState().value).toBe(255);
    expect(runWithStatus(machine, 'head bad > /dev/led')).toEqual({ output: `head: Invalid argument\n${HOME}`, status: 1 });
    expect(runWithStatus(machine, 'head badlf > /dev/led')).toEqual({ output: `head: Invalid argument\n${HOME}`, status: 1 });
    expect(machine.board.leds.getState().value).toBe(255);
  });

  it.each([
    ['head -n', 'Invalid argument'],
    ['head -n x f', 'Invalid argument'],
    ['head -n -1 f', 'Invalid argument'],
    ['head -n +1 f', 'Invalid argument'],
    ['head -n 32768 f', 'Invalid argument'],
    ['head -n 65540 f', 'Invalid argument'], // × 10 が 16 ビットであふれると 4 になる（SC-23）
    ['head -n 70000 f', 'Invalid argument'], // 同じく 4,464 になる
    ['head -n 1 f f', 'Invalid argument'],
    ['head f f', 'Invalid argument'],
    ['head -n5', 'No such file or directory'],
  ])('引数の誤り: %s は %s（EINVAL なら、何も開かず、読まない）', (line, text) => {
    const machine = bootHome(fsWith({ '/home/f': bytes(NUMBERS) }));
    const opens = openedPaths(machine, head);
    const reads = failAt(machine, head, '_read', 0, 0);
    expect(runWithStatus(machine, line, both(opens.hooks, reads.hooks))).toEqual({ output: `head: ${text}\n${HOME}`, status: 1 });
    expect(opens.paths).toEqual(text === 'Invalid argument' ? [] : ['-n5']);
    expect(reads.seen.count).toBe(0);
  });
});

describe('hexdump（SC-28。要件 8.2）', () => {
  const hex = (value: number, width: number) => value.toString(16).toUpperCase().padStart(width, '0');
  /** 期待する出力（offset から 16 バイトずつ）。 */
  function dump(data: Uint8Array, offset = 0): string {
    let text = '';
    for (let start = 0; start < data.length; start += 16) {
      const chunk = data.slice(start, start + 16);
      const cells = Array.from({ length: 16 }, (_, index) => (index < chunk.length ? hex(chunk[index]!, 2) : '  '));
      const chars = Array.from(chunk, (value) => (value >= 0x20 && value <= 0x7e ? String.fromCharCode(value) : '.')).join('');
      text += `${hex(offset + start, 8)}  ${cells.slice(0, 8).join(' ')}  ${cells.slice(8).join(' ')}  |${chars}|\n`;
    }
    return text;
  }
  const sample = (length: number) => Uint8Array.from({ length }, (_, index) => (index * 37 + 5) & 0xff);

  it('docs/syscall.md の例と同じ形（左の | は 61 桁目。16 バイトの行は 78 文字、n バイトの行は 62 + n 文字）', () => {
    const machine = bootHome(fsWith({ '/home/hello.txt': bytes('Hello, LrexOS!\nhexdump\n') }));
    const expected =
      '00000000  48 65 6C 6C 6F 2C 20 4C  72 65 78 4F 53 21 0A 68  |Hello, LrexOS!.h|\n' +
      '00000010  65 78 64 75 6D 70 0A                              |exdump.|\n';
    expect(runWithStatus(machine, 'hexdump hello.txt')).toEqual({ output: `${expected}${HOME}`, status: 0 });
    const [full = '', last = ''] = expected.split('\n');
    expect([full.length, full.indexOf('|') + 1, last.length, last.indexOf('|') + 1]).toEqual([78, 61, 62 + 7, 61]);
  });

  it.each([0, 1, 15, 16, 17, 32])('%i バイト（空なら何も出さない）', (length) => {
    const data = sample(length);
    const fs = fsWith({ '/home/d': data });
    const machine = bootHome(fs);
    expect(runWithStatus(machine, 'hexdump d > out')).toEqual({ output: HOME, status: 0 });
    expect(new TextDecoder().decode(readFile(fs, '/home/out'))).toBe(dump(data));
  });

  it('文字の欄は 0x20〜0x7E だけをそのまま出す（0x1F・0x7F・0x80 は .）', () => {
    const machine = bootHome(fsWith({ '/home/c': Uint8Array.from([0x1f, 0x20, 0x7e, 0x7f, 0x80, 0x00, 0xff, 0x41]) }));
    expect(runWithStatus(machine, 'hexdump c')).toEqual({
      output: `00000000  1F 20 7E 7F 80 00 FF 41                           |. ~....A|\n${HOME}`,
      status: 0,
    });
  });

  it('ファイルをつないだ 1 つの並びにする（境で行を切らない）。標準入力も読める', () => {
    const a = sample(10);
    const b = Uint8Array.from({ length: 13 }, (_, index) => 0x41 + index);
    const machine = bootHome(fsWith({ '/home/a': a, '/home/b': b }));
    expect(runWithStatus(machine, 'hexdump a b')).toEqual({ output: `${dump(joined(a, b))}${HOME}`, status: 0 });
    expect(runWithStatus(machine, 'cat b a | hexdump')).toEqual({ output: `${dump(joined(b, a))}${HOME}`, status: 0 });
  });

  it('位置は 8 桁の 16 進で、16 ビットを超えても続く（65,552 バイト）', () => {
    const data = sample(65552);
    const fs = fsWith({ '/home/d': data });
    const machine = bootHome(fs);
    // 1 行に約 5 万 T ステートかかる（実測）
    expect(runWithStatus(machine, 'hexdump d > out', undefined, 600_000_000)).toEqual({ output: HOME, status: 0 });
    const text = new TextDecoder().decode(readFile(fs, '/home/out'));
    expect(text).toBe(dump(data));
    expect(text.split('\n').slice(-3, -1).map((line) => line.slice(0, 8))).toEqual(['0000FFF0', '00010000']);
  }, 60_000);

  it('途中のファイルが無いときは、読めた分の行（16 バイトに満たない行を含む）の後に文を出し、残りを処理しない', () => {
    const a = sample(20);
    const machine = bootHome(fsWith({ '/home/a': a, '/home/c': sample(3) }));
    const opens = openedPaths(machine, hexdump);
    expect(runWithStatus(machine, 'hexdump a missing c', opens.hooks)).toEqual({
      output: `${dump(a)}hexdump: No such file or directory\n${HOME}`,
      status: 1,
    });
    expect(opens.paths).toEqual(['a', 'missing']);
    // read の失敗も同じ（a の 18 バイトを読んだ後）
    const device = readDevice(machine, hexdump, { failAfter: 18 });
    expect(runWithStatus(machine, 'hexdump a c', device.hooks)).toEqual({
      output: `${dump(a.slice(0, 18))}hexdump: I/O error\n${HOME}`,
      status: 1,
    });
    // 入力の close の失敗も同じ（16 バイトに満たない 4 バイトの行を出してから）
    const closes = failAt(machine, hexdump, '_close', 1, EIO);
    expect(runWithStatus(machine, 'hexdump a c', closes.hooks)).toEqual({
      output: `${dump(a)}hexdump: I/O error\n${HOME}`,
      status: 1,
    });
    // 1 回だけの出力のエラーの後は、もう書けても、何も出さない（SC-21）
    const writes = failAt(machine, hexdump, '_lrx_write_all', 1, ENOSPC);
    expect(runWithStatus(machine, 'hexdump a c', writes.hooks)).toEqual({
      output: `hexdump: No space left on device\n${HOME}`,
      status: 1,
    });
    // 入力のエラー（missing）の後に、持ち越した 3 バイトの行を出すのが失敗する（/dev/led は数でない行が EINVAL）:
    // 出力のエラーの文だけを出して 1（SC-28。要件 ERR-05）
    expect(runWithStatus(machine, 'hexdump c missing > /dev/led')).toEqual({ output: `hexdump: Invalid argument\n${HOME}`, status: 1 });
    expect(machine.board.leds.getState().value).toBe(0);
    expect(machine.fs?.handles()).toEqual([]);
  });
});

describe('4 本の出力のエラー（SC-21。docs/syscall.md の 10 章）', () => {
  it.each([
    ['grep a x y', grep, bytes('a\n'), 2],
    ['wc x y', wc, bytes('a\n'), 1],
    ['hexdump x y', hexdump, new Uint8Array(40).fill(0x41), 1],
  ] as const)('%s > /dev/led は、最初の行の LF で Invalid argument になり、y を開かない', (line, app, x, status) => {
    const machine = bootHome(fsWith({ '/home/x': x, '/home/y': bytes('a\n') }));
    const opens = openedPaths(machine, app);
    expect(runWithStatus(machine, `${line} > /dev/led`, opens.hooks)).toEqual({
      output: `${app.name}: Invalid argument\n${HOME}`,
      status,
    });
    expect(opens.paths).toEqual(['x']);
    expect(machine.board.leds.getState().value).toBe(0);
  });

  it.each([
    ['grep a x', bytes('ab\n'), 'a', 2],
    ['wc x', bytes('ab\n'), ' ', 1],
    ['head x', bytes('ab\n'), 'a', 1],
    ['hexdump x', bytes('ab'), '0', 1],
  ] as const)('空きが 1 バイトの FS で、%s > f は No space left on device で終わり、f に先頭の 1 バイトが残る', (line, x, first, status) => {
    const fs = fsWith({ '/home/x': x, '/home/f': new Uint8Array(0) });
    fillFs(fs, 1);
    const machine = bootHome(fs);
    const name = line.split(' ')[0];
    expect(runWithStatus(machine, `${line} > f`)).toEqual({ output: `${name}: No space left on device\n${HOME}`, status });
    expect(readFile(fs, '/home/f')).toEqual(bytes(first));
  });

  it('grep・wc は、入力のエラーでは続け、出力のエラーでは止まる', () => {
    const machine = bootHome(fsWith({ '/home/x': bytes('1\n'), '/home/y': bytes('1\n') }));
    expect(runWithStatus(machine, 'grep 1 missing x y')).toEqual({
      output: `grep: No such file or directory\nx:1\ny:1\n${HOME}`,
      status: 2,
    });
    const grepOpens = openedPaths(machine, grep);
    expect(runWithStatus(machine, 'grep 1 x missing y > /dev/led', grepOpens.hooks)).toEqual({
      output: `grep: Invalid argument\n${HOME}`,
      status: 2,
    });
    expect(grepOpens.paths).toEqual(['x']);
    expect(runWithStatus(machine, 'wc missing x y')).toEqual({
      output: `wc: No such file or directory\n      1       1       2 x\n      1       1       2 y\n      2       2       4 total\n${HOME}`,
      status: 1,
    });
    const wcOpens = openedPaths(machine, wc);
    expect(runWithStatus(machine, 'wc x missing y > /dev/led', wcOpens.hooks)).toEqual({
      output: `wc: Invalid argument\n${HOME}`,
      status: 1,
    });
    expect(wcOpens.paths).toEqual(['x']);
  });
});
