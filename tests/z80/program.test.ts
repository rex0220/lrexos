// 外部プログラムの読み込みと実行を、Z80 で動かして確かめる（Phase 3 Step 2）。
//
// LRX は tests/z80/lrx.ts で、手で組み立てたアプリから作り、HostFS に置く。シェルの行（machine.line）で動かす
// のを基本とし、終了の値と引数の上限は、program_run を直接呼んで確かめる（docs/architecture.md の 6.1）。
// 検査の 1 つずつの順と境界は、ホストのテスト（tests/host/test_program.c）が確かめる。ここでは、Z80 の上での
// 読み込み（32,767 バイトを超える分け読み）、レジスタとスタック、引数の配置、BSS、後始末、Ctrl-C、
// ファイルの差し替え（EF-11）、lrx-builder と OS の結果のそろいを確かめる。
//
// docs/executable-format.md の 3 章・4 章（EF-02〜EF-04、EF-06、EF-11、EF-12）・5 章（EF-09）・8 章。
// docs/architecture.md の AD-06、AD-27、AD-28。docs/abi-z80.md の 6 章。docs/syscall.md の SC-14、SC-16。
// 要件 SH-04、SH-06、EXE-01〜EXE-06、MEM-05、CON-05。
import { runBatch } from '@z80-lens/core';
import { describe, expect, it } from 'vitest';
import { SYS, code, ld, ret, sysargs } from './asm';
import { O, errno, le16, pattern } from './bios';
import { LRX, REC, calls, cstring, fsWithPrograms, hello, image, lrx } from './lrx';
import { Kernel } from './kernel';
import { LrexMachine, PROMPT, lf } from './machine';
import { buildLrx, checkHeader, encodeLrx, type LrxHeader } from '../../tools/lrx-builder.ts';

const prompt = (cwd: string) => `lrex:${cwd}$ `;
const GUARD = 0xee;

/** 1 行を打って、エコーの後に出たもの（コマンドの出力と、次のプロンプト）を返す。 */
function run(machine: LrexMachine, text: string): string {
  const output = machine.line(text);
  expect(output.startsWith(`${text}\n`)).toBe(true);
  return output.slice(text.length + 1);
}

/** files を置いた HostFS（/bin・/home を持つ）で起動する。 */
function boot(files: Readonly<Record<string, ArrayLike<number>>> = {}): LrexMachine {
  return new LrexMachine({ hostFs: fsWithPrograms(files) });
}

function word(machine: LrexMachine, address: number): number {
  const [low = 0, high = 0] = machine.peek(address, 2);
  return low | (high << 8);
}

/** アプリの領域（0x0100〜0x9FFF）を GUARD で埋める。 */
function guardAppArea(machine: LrexMachine): void {
  machine.poke(0x0100, new Array<number>(0xa000 - 0x0100).fill(GUARD));
}

/** アプリの領域が、すべて GUARD のままか。 */
function appAreaUntouched(machine: LrexMachine): boolean {
  return machine.peek(0x0100, 0xa000 - 0x0100).every((byte) => byte === GUARD);
}

/** アプリが動いていない印（kernel_sp が 0）と、HostFS のハンドルが残っていないこと。 */
function expectIdle(machine: LrexMachine): void {
  expect(word(machine, machine.symbol('_kernel_sp'))).toBe(0);
  expect(machine.fs?.handles()).toEqual([]);
}

describe('シェルから実行する（要件 SH-04、EXE-04。AD-28）', () => {
  it('/bin/<名前> を読み込んで、入口へ飛ぶ。HL = argc、DE = argv、戻り先は main_returned、SP は 0x9EFE', () => {
    const machine = boot({ '/bin/hello': lrx(hello()) });
    expect(run(machine, 'hello a "b c"')).toBe(`hi\n${PROMPT}`);
    expect(word(machine, REC)).toBe(3);
    expect(word(machine, REC + 2)).toBe(0x9f00);
    expect(word(machine, REC + 4)).toBe(0x9efe);
    expect(word(machine, REC + 6)).toBe(3); // write の結果
    expect(word(machine, 0x9efe)).toBe(machine.symbol('main_returned'));
    expectIdle(machine);
  });

  it('引数は 0x9F00 から: argv の配列（最後は 0）、その直後に文字列（打たれたまま。argv[0] は打った名前。EF-09）', () => {
    const machine = boot({ '/bin/hello': lrx(hello()) });
    expect(run(machine, '/bin/../bin/hello a "b c" \'\'')).toBe(`hi\n${PROMPT}`);
    const strings = [...cstring('/bin/../bin/hello'), ...cstring('a'), ...cstring('b c'), ...cstring('')];
    expect(machine.peek(0x9f00, 10 + strings.length)).toEqual([
      ...le16(0x9f0a),
      ...le16(0x9f0a + 18),
      ...le16(0x9f0a + 20),
      ...le16(0x9f0a + 24),
      0,
      0,
      ...strings,
    ]);
    expect(word(machine, REC)).toBe(4);
  });

  it('16 個の引数（シェルの上限。要件 MEM-05）', () => {
    const machine = boot({ '/bin/hello': lrx(hello()) });
    const args = ['hello', ...'123456789abcdef'];
    expect(run(machine, args.join(' '))).toBe(`hi\n${PROMPT}`);
    expect(word(machine, REC)).toBe(16);
    const table = machine.peek(0x9f00, 34);
    expect(table.slice(32)).toEqual([0, 0]);
    let at = 0x9f00 + 34;
    args.forEach((arg, index) => {
      expect(word(machine, 0x9f00 + 2 * index)).toBe(at);
      expect(machine.peek(at, arg.length + 1)).toEqual(cstring(arg));
      at += arg.length + 1;
    });
  });

  it('127 文字のコマンド行（シェルの上限）', () => {
    const machine = boot({ '/bin/hello': lrx(hello()) });
    const line = `hello ${'w'.repeat(60)} ${'v'.repeat(60)}`;
    expect(line.length).toBe(127);
    expect(run(machine, line)).toBe(`hi\n${PROMPT}`);
    expect(word(machine, REC)).toBe(3);
    expect(machine.peek(0x9f00 + 8, 6 + 61 + 61)).toEqual([
      ...cstring('hello'),
      ...cstring('w'.repeat(60)),
      ...cstring('v'.repeat(60)),
    ]);
  });

  it('同じプログラムと別のプログラムを交互に何度も実行しても、結果は変わらない（要件 EXE-06）', () => {
    const machine = boot({
      '/bin/hello': lrx(hello(), { bssSize: 8 }),
      '/bin/big': lrx([0xc9, ...pattern(257)]),
      '/bin/exit': lrx(calls([sysargs(SYS.EXIT, 1)])),
    });
    for (let round = 0; round < 5; round++) {
      expect(run(machine, 'hello')).toBe(`hi\n${PROMPT}`);
      expect(run(machine, 'big')).toBe(PROMPT);
      expect(run(machine, 'hello x')).toBe(`hi\n${PROMPT}`);
      // big が書いたイメージの後ろでも、BSS は 0 から始まる
      expect(machine.peek(0x0100 + 43, 8)).toEqual(new Array<number>(8).fill(0));
      expect(run(machine, 'exit')).toBe(PROMPT);
      expect(run(machine, 'nosuch')).toBe(`nosuch: No such file or directory\n${PROMPT}`);
      expectIdle(machine);
    }
  });

  it('名前に / があればそのパス（相対パスはカレントディレクトリから）、無ければ /bin/<名前>', () => {
    const machine = boot({ '/bin/hello': lrx(hello()), '/home/tool': lrx(hello()) });
    expect(run(machine, 'cd /home')).toBe(prompt('/home'));
    expect(run(machine, './tool')).toBe(`hi\n${prompt('/home')}`);
    expect(run(machine, 'tool')).toBe(`tool: No such file or directory\n${prompt('/home')}`);
    expect(run(machine, 'hello')).toBe(`hi\n${prompt('/home')}`);
    expect(run(machine, '../bin/hello')).toBe(`hi\n${prompt('/home')}`);
    expect(run(machine, 'bin/hello')).toBe(`bin/hello: No such file or directory\n${prompt('/home')}`);
  });

  it('終了コードは表示しない（RET の DE、exit のどちらも。要件 SH-06）', () => {
    const exit = calls([sysargs(SYS.EXIT, 255)]);
    const machine = boot({ '/bin/hello': lrx(hello(0x1234)), '/bin/exit': lrx(exit) });
    expect(run(machine, 'hello')).toBe(`hi\n${PROMPT}`);
    expect(run(machine, 'exit')).toBe(PROMPT);
    expectIdle(machine);
  });

  it('BSS を 0 で埋める。BSS の後ろは触らない（EF-02）', () => {
    const machine = boot({ '/bin/hello': lrx(hello(), { bssSize: 16 }) });
    guardAppArea(machine);
    expect(run(machine, 'hello')).toBe(`hi\n${PROMPT}`);
    expect(machine.peek(0x0100, 43)).toEqual(hello());
    expect(machine.peek(0x0100 + 43, 17)).toEqual([...new Array<number>(16).fill(0), GUARD]);
  });

  it('イメージの大きさ: 1・255・256・257 バイト、いちばん大きい 40,384 バイト（32,767 バイトを超えて分けて読む）', () => {
    const sizes = [1, 255, 256, 257, 32767, 32768, 40384];
    const files: Record<string, Uint8Array> = {};
    for (const size of sizes) {
      files[`/bin/s${size}`] = lrx([0xc9, ...pattern(size - 1, size)]); // 入口は RET
    }
    const machine = boot(files);
    for (const size of sizes) {
      guardAppArea(machine);
      expect(run(machine, `s${size}`), String(size)).toBe(PROMPT);
      const loaded = machine.peek(0x0100, size + 1);
      expect(loaded.slice(0, size)).toEqual([0xc9, ...pattern(size - 1, size)]);
      if (size < 40384) {
        expect(loaded[size], String(size)).toBe(GUARD);
      }
      expectIdle(machine);
    }
  });
});

describe('実行できないもの（4 章。要件 EXE-03、SH-04）', () => {
  const good = (header: Partial<LrxHeader> = {}): Uint8Array => lrx(hello(), header);
  const patched = (offset: number, value: number): Uint8Array => {
    const bytes = good();
    bytes[offset] = value;
    return bytes;
  };
  const cases: readonly (readonly [string, ArrayLike<number> | undefined, string])[] = [
    ['nosuch', undefined, 'No such file or directory'],
    ['short', good().subarray(0, 31), 'Exec format error'],
    ['empty', [], 'Exec format error'],
    ['magic', patched(3, 0x00), 'Exec format error'],
    ['format', patched(4, 2), 'Exec format error'],
    ['arch', patched(5, 2), 'Exec format error'],
    ['abi', patched(6, 2), 'Exec format error'],
    ['reserved', patched(31, 1), 'Exec format error'],
    ['load', good({ load: 0x0200, entry: 0x0200 }), 'Exec format error'],
    ['longer', [...good(), 0], 'Exec format error'],
    ['shorter', good().subarray(0, 32 + 42), 'Exec format error'],
    ['entry', good({ entry: 0x0100 + 43 }), 'Exec format error'],
    ['stack', good({ stackSize: 63 }), 'Exec format error'],
    ['big', good({ bssSize: 0x9f00 - 0x0100 - 43 - 64 + 1 }), 'Out of memory'],
  ];

  it('誤りの文を出し、アプリの領域を書き換えず、FD とハンドルを残さない。次のコマンドは動く', () => {
    const files: Record<string, ArrayLike<number>> = {};
    for (const [name, bytes] of cases) {
      if (bytes !== undefined) {
        files[`/bin/${name}`] = bytes;
      }
    }
    const machine = boot(files);
    guardAppArea(machine);
    for (const [name, , text] of cases) {
      expect(run(machine, name), name).toBe(`${name}: ${text}\n${PROMPT}`);
      expect(appAreaUntouched(machine), name).toBe(true);
      expectIdle(machine);
    }
    expect(run(machine, 'pwd')).toBe(`/\n${PROMPT}`);
  });

  it('ディレクトリとデバイス: 開かずに断る（/dev/tty で入力を待たない。EF-03）', () => {
    const machine = boot();
    guardAppArea(machine);
    expect(run(machine, '/bin')).toBe(`/bin: Is a directory\n${PROMPT}`);
    expect(run(machine, '/dev')).toBe(`/dev: Is a directory\n${PROMPT}`);
    expect(run(machine, '/dev/tty')).toBe(`/dev/tty: Exec format error\n${PROMPT}`);
    expect(run(machine, '/dev/null')).toBe(`/dev/null: Exec format error\n${PROMPT}`);
    expect(run(machine, '/home/readme.txt')).toBe(`/home/readme.txt: Exec format error\n${PROMPT}`);
    expect(appAreaUntouched(machine)).toBe(true);
    expectIdle(machine);
  });

  it('名前が長すぎる（/bin/ を足した名前の要素が 64 バイト以上）', () => {
    const machine = boot();
    const name = 'n'.repeat(64);
    expect(run(machine, name)).toBe(`${name}: File name too long\n${PROMPT}`);
    expect(run(machine, 'n'.repeat(63))).toBe(`${'n'.repeat(63)}: No such file or directory\n${PROMPT}`);
  });

  it('HostFS が無ければ、I/O error（/dev の名前は表で答える）', () => {
    const machine = new LrexMachine({ hostFs: 'none' });
    expect(run(machine, 'hello')).toBe(`hello: I/O error\n${PROMPT}`);
    expect(run(machine, '/dev/tty')).toBe(`/dev/tty: Exec format error\n${PROMPT}`);
  });
});

describe('後始末（AD-06。docs/syscall.md の SC-14、SC-16）', () => {
  it('アプリが FD 1 を差し替え、FD 3 を開いたまま終わっても、次のコマンドの出力は tty に届き、何も残らない', () => {
    const OUT = 0x01c0;
    const README = 0x01c8;
    const TEXT = 0x01e0;
    const app = calls(
      [
        sysargs(SYS.CLOSE, 1),
        sysargs(SYS.OPEN, OUT, O.WRITE | O.CREATE | O.TRUNC),
        sysargs(SYS.WRITE, 1, TEXT, 2),
        sysargs(SYS.OPEN, README, O.READ),
      ],
      [
        [OUT, cstring('/out')],
        [README, cstring('/home/readme.txt')],
        [TEXT, [0x78, 0x0a]],
      ],
    );
    const machine = boot({ '/bin/fds': lrx(app) });
    expect(run(machine, 'fds')).toBe(PROMPT);
    expect([0, 2, 4, 6].map((offset) => word(machine, REC + 8 + offset))).toEqual([0, 1, 2, 3]);
    expect(run(machine, 'echo ok')).toBe(`ok\n${PROMPT}`);
    expectIdle(machine);
    const out = machine.fs?.readFile('/out');
    expect(out?.ok === true ? [...out.value] : undefined).toEqual([0x78, 0x0a]);
    // もう一度動かしても同じ（FD 3 が空いている）
    expect(run(machine, 'fds')).toBe(PROMPT);
    expect(word(machine, REC + 14)).toBe(3);
  });

  it('FD 1 を /dev/null（種類と向きは tty と同じで、デバイスが違う）に替えても、tty に戻す', () => {
    const NULL = 0x01c0;
    const app = calls([sysargs(SYS.CLOSE, 1), sysargs(SYS.OPEN, NULL, O.WRITE)], [[NULL, cstring('/dev/null')]]);
    const machine = boot({ '/bin/quiet': lrx(app) });
    expect(run(machine, 'quiet')).toBe(PROMPT);
    expect(word(machine, REC + 10)).toBe(1);
    expect(run(machine, 'echo ok')).toBe(`ok\n${PROMPT}`);
    expectIdle(machine);
  });

  it('tty を読んでいる間の Ctrl-C: ^C を 1 回だけ出し、文を出さずに次のプロンプトへ（SC-16）', () => {
    const app = calls([sysargs(SYS.READ, 0, 0x0200, 10)]);
    const machine = boot({ '/bin/reader': lrx(app) });
    // アプリが tty の行を待つ（プロンプトは出ない）
    expect(machine.line('reader')).toBe('reader\n');
    expect(word(machine, machine.symbol('_kernel_sp'))).not.toBe(0);
    expect(machine.type('ab')).toBe('ab');
    expect(machine.sendBreak()).toBe(`^C\n${PROMPT}`);
    expectIdle(machine);
    expect(word(machine, REC + 8)).toBe(0); // read は戻らなかった
    expect(run(machine, 'pwd')).toBe(`/\n${PROMPT}`);
  });

  it('アプリが行の一部だけを読んで終わっても、読み残しは次のコマンドに渡らない', () => {
    const app = calls([sysargs(SYS.READ, 0, 0x0200, 1)]);
    const machine = boot({ '/bin/reader': lrx(app) });
    expect(machine.line('reader')).toBe('reader\n');
    expect(machine.line('pwd')).toBe(`pwd\n${PROMPT}`); // アプリが "p" を読んだ。"wd" は捨てた
    expect(word(machine, REC + 8)).toBe(1);
    expect(machine.peek(0x0200, 1)).toEqual([0x70]);
    expect(run(machine, 'pwd')).toBe(`/\n${PROMPT}`);
  });
});

describe('ファイルの差し替え（EF-11。順 1 と順 4 の間に、ホストが置き換える）', () => {
  /** 行を打ち、k_open の入口まで動かして、replace を行ってから、次の入力待ちまで動かす。出力を返す。 */
  function replaceBeforeOpen(machine: LrexMachine, text: string, replace: () => void): string {
    const kOpen = machine.symbol('_k_open');
    machine.board.uart.receive(Array.from(`${text}\r`, (c) => c.charCodeAt(0)));
    let output = '';
    let first = true;
    for (let guard = 0; machine.board.cpu.pc !== kOpen || first; guard++) {
      if (guard > 10_000) {
        throw new Error('k_open was not called');
      }
      const summary = runBatch(machine.board, { maxTStates: 66_000, breakpoints: new Set([kOpen]), ignoreBreakpointAtStart: first });
      first = false;
      output += String.fromCharCode(...machine.board.uart.takeOutput());
      expect(summary.stopReason).not.toBe('halted');
    }
    replace();
    return lf(output + machine.run().text);
  }

  it('開いた後に取り直した大きさで検査する: 正しい LRX を、開く前に 1 バイト長いものに置き換えると、断る', () => {
    const machine = boot({ '/bin/hello': lrx(hello()) });
    const output = replaceBeforeOpen(machine, 'hello', () => {
      expect(machine.fs?.writeFile('/bin/hello', Uint8Array.from([...lrx(hello()), 0])).ok).toBe(true);
    });
    expect(output).toBe(`hello\nhello: Exec format error\n${PROMPT}`);
    expectIdle(machine);
  });

  it('1 バイト短いものに置き換えると断り、大きさの違う正しい LRX に置き換えると動く', () => {
    const machine = boot({ '/bin/hello': lrx(hello()) });
    const shorter = replaceBeforeOpen(machine, 'hello', () => {
      expect(machine.fs?.writeFile('/bin/hello', lrx(hello()).subarray(0, 32 + 42)).ok).toBe(true);
    });
    expect(shorter).toBe(`hello\nhello: Exec format error\n${PROMPT}`);
    // 31 バイト短かった（74 バイト）ファイルを、100 バイト長いイメージの正しい LRX に置き換える
    const bigger = replaceBeforeOpen(machine, 'hello', () => {
      expect(machine.fs?.writeFile('/bin/hello', lrx([...hello(), ...new Array<number>(100).fill(0)])).ok).toBe(true);
    });
    expect(bigger).toBe(`hello\nhi\n${PROMPT}`);
    expectIdle(machine);
  });

  it('逆に、長すぎる LRX を、開く前に正しいものに置き換えると、動く', () => {
    const machine = boot({ '/bin/hello': [...lrx(hello()), 0] });
    expect(run(machine, 'hello')).toBe(`hello: Exec format error\n${PROMPT}`);
    const output = replaceBeforeOpen(machine, 'hello', () => {
      expect(machine.fs?.writeFile('/bin/hello', lrx(hello())).ok).toBe(true);
    });
    expect(output).toBe(`hello\nhi\n${PROMPT}`);
    expectIdle(machine);
  });
});

describe('program_run を直接呼ぶ（EF-12。docs/abi-z80.md の 2.2）', () => {
  // 直接呼ぶときの戻り先（0x0100）にブレークポイントがあるので、入口は 0x0102 にする
  const ENTRY = 0x0102;
  const PATH = 0x9000;
  const ARGV = 0x90c0; // パス（最大 128 バイト）の後ろ
  const STRINGS = 0x9100;

  /** 引数を置いて program_run(path, argc, argv) を呼ぶ。argc は args の数と違ってよい。 */
  function programRun(machine: LrexMachine, path: string, args: readonly string[], argc = args.length): number {
    machine.poke(PATH, cstring(path));
    let at = STRINGS;
    const table: number[] = [];
    for (const arg of args) {
      table.push(...le16(at));
      machine.poke(at, cstring(arg));
      at += cstring(arg).length;
    }
    machine.poke(ARGV, [...table, 0, 0]);
    return machine.call('_program_run', { hl: PATH, de: argc, stack: [le16(ARGV)] }, { console: true }).value;
  }

  const app = (program: readonly number[]): Uint8Array => lrx([0, 0, ...program], { entry: ENTRY });

  it('main の戻り値（DE）の下位 8 ビット、exit の値を返す', () => {
    const exitBlock = 0x0140;
    const machine = boot({
      '/bin/ret': app(code(ld.de(0x1234), ret)),
      '/bin/exit': lrx(image(code([0, 0], ld.hl(exitBlock), [0xcf], [0x76]), [[exitBlock, sysargs(SYS.EXIT, 200)]]), {
        entry: ENTRY,
      }),
    });
    expect(programRun(machine, '/bin/ret', ['ret'])).toBe(0x34);
    expect(programRun(machine, '/bin/exit', ['exit'])).toBe(200);
    expectIdle(machine);
  });

  it('誤りは負のエラー番号で返し、アプリの領域を書き換えない', () => {
    const machine = boot({ '/bin/ret': app(code(ld.de(0), ret)), '/bin/bad': lrx(hello(), { stackSize: 0 }) });
    const cases: readonly (readonly [string, string])[] = [
      ['/bin/nosuch', 'ENOENT'],
      ['/bin', 'EISDIR'],
      ['/dev/tty', 'ENOEXEC'],
      ['/bin/bad', 'ENOEXEC'],
      [`/${'x'.repeat(64)}`, 'ENAMETOOLONG'],
    ];
    // 引数の置き場所（PATH・ARGV・STRINGS）の外を GUARD で埋める: イメージの側（0x0100〜0x8FFF）と、引数の領域
    const untouched = (): boolean =>
      machine.peek(0x0100, 0x8f00).every((byte) => byte === GUARD) &&
      machine.peek(0x9f00, 0x100).every((byte) => byte === GUARD);
    for (const [path, name] of cases) {
      machine.poke(0x0100, new Array<number>(0x8f00).fill(GUARD));
      machine.poke(0x9f00, new Array<number>(0x100).fill(GUARD));
      expect(programRun(machine, path, ['x']), path).toBe(-errno(name));
      expect(untouched(), path).toBe(true);
      expectIdle(machine);
    }
  });

  it('書くために開かれている実行ファイル: 順 4 の k_open が EBUSY（要件 FS-09。cat x > /bin/x の形）', () => {
    const machine = boot({ '/bin/ret': app(code(ld.de(0x12), ret)) });
    const k = new Kernel(machine);
    expect(k.open('/bin/ret', O.WRITE)).toBe(3);
    expect(programRun(machine, '/bin/ret', ['ret'])).toBe(-errno('EBUSY'));
    expect(k.close(3)).toBe(0);
    expect(programRun(machine, '/bin/ret', ['ret'])).toBe(0x12);
    expectIdle(machine);
  });

  it('引数の数は 1〜16、配置する大きさは 256 バイトまで（EINVAL。ファイルを調べる前。EF-09）', () => {
    const machine = boot({ '/bin/ret': app(code(ld.de(0), ret)) });
    expect(programRun(machine, '/bin/ret', [], 0)).toBe(-errno('EINVAL'));
    expect(programRun(machine, '/bin/ret', new Array<string>(17).fill('a'))).toBe(-errno('EINVAL'));
    // 無いファイルでも、引数の誤りが先（要件 ERR-05）
    expect(programRun(machine, '/bin/nosuch', [], 0)).toBe(-errno('EINVAL'));
    // 配列 4 バイト ＋ 251 文字と NUL = 256 バイトは通る。1 文字増やすと EINVAL
    expect(programRun(machine, '/bin/ret', ['y'.repeat(251)])).toBe(0);
    expect(machine.peek(0x9f00, 6)).toEqual([...le16(0x9f04), 0, 0, 0x79, 0x79]);
    expect(machine.peek(0x9fff, 1)).toEqual([0]);
    expect(programRun(machine, '/bin/ret', ['y'.repeat(252)])).toBe(-errno('EINVAL'));
    // 16 個（配列 34 バイト ＋ 222 バイト = 256）
    const sixteen = [...new Array<string>(15).fill('z'.repeat(12)), 'z'.repeat(26)];
    expect(sixteen.reduce((sum, arg) => sum + arg.length + 1, 34)).toBe(256);
    expect(programRun(machine, '/bin/ret', sixteen)).toBe(0);
    expect(word(machine, 0x9f00 + 32)).toBe(0);
    expect(programRun(machine, '/bin/ret', [...sixteen.slice(0, 15), 'z'.repeat(27)])).toBe(-errno('EINVAL'));
    expectIdle(machine);
  });
});

describe('lrx-builder と OS の結果がそろう（6.3 の「OS の検査」と 4 章の順 12・14・15・16。EF-08）', () => {
  const base: LrxHeader = { load: 0x0100, entry: 0x0100, imageSize: 16, bssSize: 0, stackSize: 64 };
  const cases: readonly (readonly [string, LrxHeader])[] = [
    ['good', base],
    ['load 0x0101', { ...base, load: 0x0101, entry: 0x0101 }],
    ['load 0x0000', { ...base, load: 0x0000, entry: 0x0000 }],
    ['entry at the last byte', { ...base, entry: 0x010f }],
    ['entry after the image', { ...base, entry: 0x0110 }],
    ['entry before load', { ...base, entry: 0x00ff }],
    ['entry 0xFFFF', { ...base, entry: 0xffff }],
    ['image 0', { ...base, imageSize: 0 }],
    ['stack 63', { ...base, stackSize: 63 }],
    ['stack 0', { ...base, stackSize: 0 }],
    ['largest image', { ...base, imageSize: 0x9f00 - 0x0100 - 64 }],
    ['one byte over (bss)', { ...base, bssSize: 0x9f00 - 0x0100 - 16 - 64 + 1 }],
    ['one byte over (stack)', { ...base, stackSize: 0x9f00 - 0x0100 - 16 + 1 }],
    ['stack 65535', { ...base, stackSize: 0xffff }],
    ['bss 65535', { ...base, bssSize: 0xffff }],
    ['image 0xFEFF', { ...base, imageSize: 0xfeff }],
    ['image 0xFF00 (16-bit sum overflows)', { ...base, imageSize: 0xff00 }],
    ['image 0xFFFF', { ...base, imageSize: 0xffff }],
    // 16 ビットの entry − load（0xFF00）が image_size より小さい: entry < load を別に確かめる（順 14 が先）
    ['entry 0 and image 0xFFFF', { ...base, entry: 0x0000, imageSize: 0xffff }],
    ['stack 63 and too large', { ...base, stackSize: 63, bssSize: 0xffff }],
  ];

  it.each(cases)('%s', (_, header) => {
    const bytes = new Uint8Array(header.imageSize);
    const offset = header.entry - header.load;
    if (offset >= 0 && offset < bytes.length) {
      bytes[offset] = 0xc9; // 入口は RET
    }
    const machine = boot({ '/bin/x': encodeLrx(header, bytes) });
    const errors = checkHeader(header);
    const expected =
      errors.length === 0
        ? PROMPT
        : errors.some((error) => !error.startsWith('size:'))
          ? `x: Exec format error\n${PROMPT}`
          : `x: Out of memory\n${PROMPT}`;
    expect(run(machine, 'x')).toBe(expected);
    expectIdle(machine);
  });

  it('表は、通るもの・ENOEXEC・ENOMEM のどれも含む', () => {
    const kinds = new Set(
      cases.map(([, header]) => {
        const errors = checkHeader(header);
        return errors.length === 0 ? 'ok' : errors.some((error) => !error.startsWith('size:')) ? 'ENOEXEC' : 'ENOMEM';
      }),
    );
    expect([...kinds].sort()).toEqual(['ENOEXEC', 'ENOMEM', 'ok']);
    expect(LRX.limit).toBe(0x9f00);
  });
});

describe('lrx-builder が作った LRX を、OS が実行する（executable-format.md 8 章の「作った LRX が 4 章の検査を通る」）', () => {
  /** 1 つのデータの記録の行。 */
  function hexRecord(address: number, data: readonly number[]): string {
    const bytes = [data.length, (address >> 8) & 0xff, address & 0xff, 0, ...data];
    const sum = bytes.reduce((total, byte) => total + byte, 0);
    return `:${[...bytes, -sum & 0xff].map((byte) => byte.toString(16).toUpperCase().padStart(2, '0')).join('')}`;
  }

  it('hello のリンクの結果と同じ形（記号の一覧と Intel HEX）から作った LRX が動き、BSS が 0 になる', () => {
    const program = hello();
    const end = 0x0100 + program.length;
    const areas: readonly (readonly [string, number, number])[] = [
      ['_CODE', 0x0100, program.length],
      ['_HOME', end, 0],
      ['_INITIALIZER', end, 0],
      ['_GSINIT', end, 0],
      ['_GSFINAL', end, 0],
      ['_DATA', end, 16],
      ['_INITIALIZED', end + 16, 0],
      ['_BSEG', end + 16, 0],
      ['_BSS', end + 16, 0],
      ['_HEAP', end + 16, 0],
      ['_CABS', 0, 0],
      ['_DABS', 0, 0],
    ];
    const noi = [
      ...areas.flatMap(([name, start, size]) => [`DEF s_${name} 0x${start.toString(16)}`, `DEF l_${name} 0x${size.toString(16)}`]),
      'DEF _start 0x100',
      'LOAD hello.ihx',
      '',
    ].join('\n');
    const records: string[] = [];
    for (let at = 0; at < program.length; at += 16) {
      records.push(hexRecord(0x0100 + at, program.slice(at, at + 16)));
    }
    const ihx = [...records, ':00000001FF', ''].join('\n');
    const result = buildLrx({ ihx, noi });
    expect(result.errors).toEqual([]);
    expect(result.header).toEqual({ load: 0x0100, entry: 0x0100, imageSize: 43, bssSize: 16, stackSize: 1024 });
    const machine = boot({ '/bin/hello': result.bytes ?? [] });
    guardAppArea(machine);
    expect(run(machine, 'hello x')).toBe(`hi\n${PROMPT}`);
    expect(machine.peek(0x0100, 43 + 17)).toEqual([...program, ...new Array<number>(16).fill(0), GUARD]);
    expectIdle(machine);
  });
});
