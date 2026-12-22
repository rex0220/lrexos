// OS のスタックの使用量を測る（docs/architecture.md の AD-03。要件 MEM-03、MSR-01）。
//
// 2 つの測り方の、大きいほうを使用量とする。
//   - SP: 1 命令ずつ進めて、命令の後の SP の最小値から出す（書かずに取っただけの場所も数える）
//   - 埋めた値: スタックの領域（0xFC00〜0xFFFF）の使っていない部分を 0xAA で埋めておき、動かした後に、
//     埋めた値と違っている、いちばん下の番地から出す（SP を通さない書き込みも、値が違っていれば見つかる）
// 場面ごとに埋め直して SP の記録を消すので、場面ごとの深さが分かる。
// 768 B（1 KiB の 75%）を超えたら失敗にする。測った値は build/stack.txt に書く（CI の記録に残す）。
// C のアプリの場面では、アプリのスタック（LRX の既定は 1,024 B。0x9F00 から下）の使用量も、SP から測って書く
// （同じく 768 B を超えたら失敗。executable-format.md の EF-06 と 7 章の「各 Phase で、コマンドごとのスタックの
// 使用量を測って記録する」）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { SYS, code, halt, ld, ret, rst08, startProgram, syscall, sysargs } from './asm';
import { BUF, Bios, O, RECORD, errno, pattern } from './bios';
import { Kernel } from './kernel';
import { cApp } from './apps';
import { breakAt, runWithStatus } from './commands';
import { LRX } from '../../tools/lrx-builder.ts';
import { calls, cstring, fsWithPrograms, hello, lrx } from './lrx';
import { HOSTFS_PORTS, KSTACK_END, KSTACK_START, LrexMachine, VERSION, VersionOnlyHostFs } from './machine';

const STACK_SIZE = KSTACK_END - KSTACK_START;
/** テストが失敗にする使用量（AD-03）。 */
const STACK_ALARM = 768;
/** アプリのスタックの既定の大きさ（executable-format.md の EF-06。lrx-builder の既定）。 */
const APP_STACK_SIZE = LRX.stackDefault;

/** 場面の名前、SP から出した値、埋めた値から出した値。 */
const measured: [string, number, number][] = [];
/** C のアプリの場面の名前と、アプリのスタックの使用量（SP から出した値）。 */
const appMeasured: [string, number][] = [];

/** machine の今の測定値を記録して、使用量（2 つの大きいほう）を返す。 */
function record(name: string, machine: LrexMachine): number {
  measured.push([name, machine.stackUsedBySp(), machine.stackUsedByFill()]);
  return machine.stackUsed();
}

/** 入力待ちの machine で、action の間にいちばん深くなったスタックの使用量を測る。 */
function measure(name: string, machine: LrexMachine, action: () => void): number {
  machine.refillStack();
  action();
  return record(name, machine);
}

/** スタックを測る machine（1 命令ずつ進めて、SP を記録する）。 */
function tracked(devices: ConstructorParameters<typeof LrexMachine>[0] = {}): LrexMachine {
  return new LrexMachine({ ...devices, trackStack: true });
}

/** シェルの場面（名前と、すること）。cd の場面は、/ に戻って終わる（くり返しても同じ深さにする）。 */
const SCENES: readonly (readonly [string, (machine: LrexMachine) => void])[] = [
  ['idle (waiting for input)', (machine) => void machine.type('')],
  ['line editing (BS, DEL, TAB, 130 chars)', (machine) => void machine.type(`abc\x08\x7F\tdef${'x'.repeat(130)}\r`)],
  ['empty line', (machine) => void machine.line('')],
  ['help', (machine) => void machine.line('help')],
  ['pwd', (machine) => void machine.line('pwd')],
  ['cd /dev and back', (machine) => { machine.line('cd /dev'); machine.line('cd ..'); }],
  ['cd (HostFS error)', (machine) => void machine.line('cd /nosuch')],
  ['echo (16 arguments)', (machine) => void machine.line('echo 1 2 3 4 5 6 7 8 9 a b c d e f')],
  ['echo (127 characters, quotes)', (machine) => void machine.line(`echo "${'x'.repeat(60)}" '${'y'.repeat(57)}'`)],
  ['unknown command', (machine) => void machine.line('nosuch')],
  ['redirection (echo > file, >> file, < file)', (machine) => {
    machine.line('echo a > out');
    machine.line('echo b >> out');
    machine.line('pwd < out');
  }],
  ['redirection (open error)', (machine) => void machine.line('echo a < nosuch > out')],
  // 既定の FS には /tmp が無い: 一時ファイルを作れない道（一時ファイルを使う場面は、C のアプリの場面）
  ['pipe (no /tmp: lrex: pipe: ...)', (machine) => void machine.line('echo a | echo b > out')],
  ['pipe (cd refused)', (machine) => void machine.line('echo a | cd /dev')],
  ['line error: missing command (| |)', (machine) => void machine.line('echo a | | echo b')],
  ['line error: unterminated quote', (machine) => void machine.line('echo "abc')],
  ['line error: too many redirections', (machine) => void machine.line('echo a > b > c')],
  ['line error: missing file name', (machine) => void machine.line('echo a >')],
  ['line error: missing command', (machine) => void machine.line('> out')],
  ['line error: too many arguments', (machine) => void machine.line('echo 1 2 3 4 5 6 7 8 9 a b c d e f g')],
  ['Ctrl-C in a line', (machine) => { machine.type('abc'); machine.sendBreak(); }],
  ['reboot', (machine) => void machine.line('reboot')],
];

describe('OS のスタックの使用量（要件 MEM-03）', () => {
  afterAll(() => {
    const maximum = Math.max(...measured.map(([, bySp, byFill]) => Math.max(bySp, byFill)));
    const lines = [`LrexOS ${VERSION} stack report`, '', 'scene                                      by SP   by fill'];
    for (const [name, bySp, byFill] of measured) {
      lines.push(`${name.padEnd(42)}${String(bySp).padStart(4)} B${String(byFill).padStart(8)} B`);
    }
    lines.push('');
    lines.push('by SP: lowest SP after each instruction. by fill: lowest overwritten byte of the 0xAA fill.');
    lines.push(`maximum ${maximum} B of ${STACK_SIZE} B (the tests fail above ${STACK_ALARM} B)`);
    if (appMeasured.length > 0) {
      lines.push('', 'app stack (C apps, from 0x9F00)          by SP');
      for (const [name, bySp] of appMeasured) {
        lines.push(`${name.padEnd(42)}${String(bySp).padStart(4)} B`);
      }
      const appMaximum = Math.max(...appMeasured.map(([, bySp]) => bySp));
      lines.push('', `app stack maximum ${appMaximum} B of ${APP_STACK_SIZE} B (the tests fail above ${STACK_ALARM} B)`);
    }
    mkdirSync(new URL('../../build/', import.meta.url), { recursive: true });
    writeFileSync(new URL('../../build/stack.txt', import.meta.url), `${lines.join('\n')}\n`);
  });

  it('起動して、プロンプトを出すまで（HostFS が無い・ある・版が合わない）', () => {
    const first = tracked({ hostFs: 'none' });
    const none = record('boot (no HostFS)', first);
    expect(none).toBeGreaterThan(0);
    expect(none).toBeLessThanOrEqual(STACK_ALARM);
    expect(first.spOutside).toBe(0);
    const real = tracked();
    expect(record('boot (HostFS protocol 1)', real)).toBeLessThanOrEqual(STACK_ALARM);
    expect(real.spOutside).toBe(0);
    const mismatch = tracked({ devices: [[HOSTFS_PORTS, new VersionOnlyHostFs(65535)]] });
    expect(record('boot (HostFS protocol 65535)', mismatch)).toBeLessThanOrEqual(STACK_ALARM);
    expect(mismatch.spOutside).toBe(0);
  });

  it('シェルの場面ごと（コマンド・行の誤り・行の編集・Ctrl-C・reboot）', () => {
    const machine = tracked();
    for (const [name, action] of SCENES) {
      const used = measure(name, machine, () => action(machine));
      expect(used, name).toBeGreaterThan(0);
      expect(used, name).toBeLessThanOrEqual(STACK_ALARM);
      // Phase 1 にはアプリが無い: SP が OS の変数とスタックの領域の外へ出ることは無い
      expect(machine.spOutside, name).toBe(0);
      // SP を通さずに、SP より下のスタックの領域へ書くコードは無い
      expect(machine.stackUsedByFill(), name).toBeLessThanOrEqual(machine.stackUsedBySp());
    }
  });

  it('同じ場面をくり返しても、reboot をはさんでも、使用量は増えない', () => {
    const machine = tracked();
    const round = () => Math.max(...SCENES.map(([, action]) => {
      machine.refillStack();
      action(machine);
      return machine.stackUsed();
    }));
    const first = round();
    expect(round()).toBe(first);
    expect(round()).toBe(first);
  });

  it('BIOS のファイルの関数（入力待ちの SP から直接呼ぶ。docs/bios.md の 7 章）', () => {
    const machine = tracked();
    const bios = new Bios(machine);
    const fs = machine.fs;
    if (fs === undefined) {
      throw new Error('no HostFS');
    }
    expect(fs.writeFile('/f', pattern(600)).ok).toBe(true);
    let handle = -1;
    const scenes: readonly (readonly [string, () => void])[] = [
      ['bios_fs_open', () => { handle = bios.open('/f', O.READ | O.WRITE); }],
      ['bios_fs_read (512 B, 2 commands)', () => void bios.read(handle, 512)],
      ['bios_fs_write (512 B, 2 commands)', () => void bios.write(handle, 512)],
      ['bios_fs_close', () => void bios.close(handle)],
      ['bios_fs_stat', () => void bios.stat('/f')],
      ['bios_fs_opendir + readdir', () => { const dir = bios.opendir('/'); bios.readdir(dir); bios.closedir(dir); }],
      ['bios_fs_mkdir', () => void bios.mkdir('/d')],
    ];
    for (const [name, action] of scenes) {
      const used = measure(name, machine, action);
      expect(used, name).toBeGreaterThan(0);
      expect(used, name).toBeLessThanOrEqual(STACK_ALARM);
      expect(machine.spOutside, name).toBe(0);
    }
    expect(handle).toBe(0);
  });

  it('カーネルのファイルの API（入力待ちの SP から直接呼ぶ。docs/syscall.md の 9 章）', () => {
    const machine = tracked();
    const k = new Kernel(machine);
    const fs = machine.fs;
    if (fs === undefined) {
      throw new Error('no HostFS');
    }
    expect(fs.writeFile('/f', pattern(600)).ok).toBe(true);
    machine.poke(BUF, pattern(512));
    // いちばん長いパス（カレントディレクトリ 125 バイトからの相対パス。結果は 127 バイト）
    const deep = `/${'a'.repeat(63)}/${'b'.repeat(60)}`;
    let fd = -1;
    const scenes: readonly (readonly [string, () => void])[] = [
      ['k_mkdir (2 levels)', () => { k.mkdir(`/${'a'.repeat(63)}`); k.mkdir(deep); }],
      ['k_open (relative, 127-byte result)', () => { k.setCwd(deep); fd = k.open('c', O.WRITE | O.CREATE); }],
      ['k_write (file, 512 B)', () => void k.write(fd, 512)],
      ['k_close (file)', () => void k.close(fd)],
      ['cd + pwd (HostFS, 125-byte path)', () => {
        machine.line('cd ..');
        machine.line(`cd ${'b'.repeat(60)}`);
        machine.line('pwd');
      }],
      ['k_open + k_read (file, 512 B)', () => { k.setCwd('/'); fd = k.open('f', O.READ); k.read(fd, 512); k.close(fd); }],
      ['k_write (tty, FD 1)', () => { machine.poke(BUF, [0x6F, 0x6B, 0x0A]); k.write(1, 3); }],
      ['k_stat (HostFS, /dev, /)', () => { k.stat('/f'); k.stat('/dev/tty'); k.stat('/'); }],
      ['k_opendir + k_readdir (HostFS)', () => { fd = k.opendir('/'); k.readdir(fd); k.closedir(fd); }],
      ['k_opendir + k_readdir (/dev)', () => { fd = k.opendir('/dev'); k.readdir(fd); k.closedir(fd); }],
      ['k_unlink', () => void k.unlink('/f')],
      ['k_open (/dev error table)', () => void k.open('/dev/foo/x', O.READ)],
      ['k_write + k_close (/dev/led)', () => {
        fd = k.open('/dev/led', O.WRITE);
        machine.poke(BUF, Array.from('12\n255\nx\n7', (c) => c.charCodeAt(0)));
        k.write(fd, 8);
        k.write(fd, 3);
        k.close(fd);
      }],
      ['k_read (/dev/dip, 1 B each)', () => {
        machine.board.dip.setValue(255);
        fd = k.open('/dev/dip', O.READ);
        while (k.read(fd, 1) > 0) {
          // 終わりまで
        }
        k.close(fd);
      }],
    ];
    for (const [name, action] of scenes) {
      const used = measure(name, machine, action);
      expect(used, name).toBeGreaterThan(0);
      expect(used, name).toBeLessThanOrEqual(STACK_ALARM);
      expect(machine.spOutside, name).toBe(0);
    }
    expect(fs.handles()).toEqual([]);
  });

  it('システムコール（program_start で動かしたアプリが RST 08h で呼ぶ。入力待ちの SP から。docs/syscall.md の 1 章）', () => {
    const machine = tracked();
    const fs = machine.fs;
    if (fs === undefined) {
      throw new Error('no HostFS');
    }
    expect(fs.writeFile('/f', pattern(600)).ok).toBe(true);
    const TEXT = 0x0500;
    const PATH = 0x0510;
    const ROOT = 0x0520;
    const BLOCKS = 0x0300;
    const RESULTS = 0x0380;
    machine.poke(TEXT, [0x6F, 0x6B, 0x0A]);
    machine.poke(PATH, [0x2F, 0x66, 0x00]); // "/f"
    machine.poke(ROOT, [0x2F, 0x00]); // "/"
    /** ブロックを置いて順に呼び、DE = 0 で RET するプログラムを動かす。結果（符号なし）を返す。 */
    const run = (blocks: readonly (readonly number[])[], console = false): number[] => {
      blocks.forEach((block, index) => machine.poke(BLOCKS + 8 * index, block));
      const program = blocks.flatMap((_, index) => syscall(BLOCKS + 8 * index, RESULTS + 2 * index));
      expect(startProgram(machine, code(program, ld.de(0), ret), { console }).value).toBe(0);
      return blocks.map((_, index) => {
        const [low = 0, high = 0] = machine.peek(RESULTS + 2 * index, 2);
        return low | (high << 8);
      });
    };
    const scenes: readonly (readonly [string, () => void])[] = [
      ['syscall write (tty, FD 1)', () => void run([sysargs(SYS.WRITE, 1, TEXT, 3)], true)],
      ['syscall open + read (512 B) + close', () => {
        expect(run([sysargs(SYS.OPEN, PATH, O.READ), sysargs(SYS.READ, 3, BUF, 512), sysargs(SYS.CLOSE, 3)]))
          .toEqual([3, 512, 0]);
      }],
      ['syscall stat (HostFS)', () => void run([sysargs(SYS.STAT, PATH, RECORD)])],
      ['syscall opendir + readdir + closedir', () => {
        expect(run([sysargs(SYS.OPENDIR, ROOT), sysargs(SYS.READDIR, 3, RECORD), sysargs(SYS.CLOSEDIR, 3)]))
          .toEqual([3, 1, 0]);
      }],
      ['syscall uname', () => void run([sysargs(SYS.UNAME, RECORD)])],
      ['syscall exit', () => {
        machine.poke(BLOCKS, sysargs(SYS.EXIT, 7));
        expect(startProgram(machine, code(ld.hl(BLOCKS), rst08, halt)).value).toBe(7);
      }],
      ['syscall with Break (^C, -EINTR)', () => {
        machine.poke(BLOCKS, sysargs(SYS.WRITE, 1, TEXT, 3));
        machine.board.uart.sendBreak();
        expect(startProgram(machine, code(ld.hl(BLOCKS), rst08, halt), { console: true }).value).toBe(-errno('EINTR'));
      }],
    ];
    for (const [name, action] of scenes) {
      const used = measure(name, machine, action);
      expect(used, name).toBeGreaterThan(0);
      expect(used, name).toBeLessThanOrEqual(STACK_ALARM);
      // アプリが動いている間は、SP がアプリの領域にある。誤った SP（0 ページ、OS のコードの領域）は無い
      expect(machine.spInApp, name).toBeGreaterThan(0);
      expect(machine.spOutside, name).toBe(0);
    }
    expect(fs.handles()).toEqual([]);
  });

  it('外部プログラムの実行（シェルから。program_run、アプリ、後始末。docs/executable-format.md の 4 章・5 章）', () => {
    const OUT = 0x01c0;
    const fds = calls(
      [sysargs(SYS.CLOSE, 1), sysargs(SYS.OPEN, OUT, O.WRITE | O.CREATE | O.TRUNC), sysargs(SYS.OPEN, OUT + 8, O.READ)],
      [
        [OUT, cstring('/out')],
        [OUT + 8, cstring('/home/readme.txt')],
      ],
    );
    const machine = tracked({
      hostFs: fsWithPrograms({
        '/bin/hello': lrx(hello(), { bssSize: 100 }),
        '/bin/big': lrx([0xc9, ...pattern(40383)]),
        '/bin/bad': lrx(hello(), { stackSize: 0 }),
        '/bin/huge': lrx(hello(), { bssSize: 0x9e00 }), // 0x0100 + 43 + 0x9E00 + 64 > 0x9F00
        '/bin/fds': lrx(fds),
        '/bin/reader': lrx(calls([sysargs(SYS.READ, 0, 0x0200, 10)])),
      }),
    });
    /** 名前、すること、アプリが動くか。 */
    const scenes: readonly (readonly [string, () => void, boolean])[] = [
      ['external: hello (16 arguments, write)', () => void machine.line('hello 1 2 3 4 5 6 7 8 9 a b c d e f'), true],
      ['external: largest image (40,384 B)', () => void machine.line('big'), true],
      ['external: not found', () => void machine.line('nosuch'), false],
      ['external: bad header (ENOEXEC)', () => void machine.line('bad'), false],
      ['external: too large (ENOMEM)', () => void machine.line('huge'), false],
      ['external: /dev/tty (ENOEXEC)', () => void machine.line('/dev/tty'), false],
      ['external: files left open (cleanup)', () => void machine.line('fds'), true],
      ['external: Ctrl-C while reading tty', () => { machine.line('reader'); machine.sendBreak(); }, true],
    ];
    for (const [name, action, runs] of scenes) {
      const used = measure(name, machine, action);
      expect(used, name).toBeGreaterThan(0);
      expect(used, name).toBeLessThanOrEqual(STACK_ALARM);
      // アプリが動く場面だけ、SP がアプリの領域に入る。断るときは、アプリのスタックに移らない
      expect(machine.spInApp > 0, name).toBe(runs);
      expect(machine.spOutside, name).toBe(0);
    }
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('C のアプリの実行（crt0・libc・補助関数・外部コマンド・パイプ・サンプル。シェルから。Phase 3 Step 3・4、Phase 4 Step 2〜4、Phase 5a）', () => {
    const led = cApp('bin', 'led');
    const machine = tracked({
      hostFs: fsWithPrograms(
        {
          '/bin/hello': cApp('bin', 'hello').lrx,
          '/bin/ls': cApp('bin', 'ls').lrx,
          '/bin/cat': cApp('bin', 'cat').lrx,
          '/bin/cp': cApp('bin', 'cp').lrx,
          '/bin/rm': cApp('bin', 'rm').lrx,
          '/bin/mkdir': cApp('bin', 'mkdir').lrx,
          '/bin/uname': cApp('bin', 'uname').lrx,
          '/bin/grep': cApp('bin', 'grep').lrx,
          '/bin/wc': cApp('bin', 'wc').lrx,
          '/bin/head': cApp('bin', 'head').lrx,
          '/bin/hexdump': cApp('bin', 'hexdump').lrx,
          '/bin/led': led.lrx,
          '/bin/guess': cApp('bin', 'guess').lrx,
          '/bin/memo': cApp('bin', 'memo').lrx,
          '/bin/primes': cApp('bin', 'primes').lrx,
          '/home/lines': new TextEncoder().encode('one a\ntwo b\nthree a\nfour\n\x7f\x80 tail'),
          '/home/data': Uint8Array.from({ length: 1300 }, (_, index) => 0x20 + (index % 95)),
          '/bin/abi': cApp('test-apps', 'abi').lrx,
          '/bin/arith': cApp('test-apps', 'arith').lrx,
          '/bin/example': cApp('test-apps', 'example').lrx,
          '/bin/fileop': cApp('test-apps', 'fileop').lrx,
        },
        ['/tmp'],
      ),
    });
    const scenes: readonly (readonly [string, () => void])[] = [
      ['C app: hello (15 arguments)', () => void machine.line('hello 1 2 3 4 5 6 7 8 9 a b c d e f')],
      ['C app: example (puts)', () => void machine.line('example')],
      ['C app: abi (exit)', () => void machine.line('abi exit 7')],
      ['C app: arith (helpers)', () => void machine.line('arith')],
      ['command: ls / and ls /dev', () => {
        machine.line('ls /');
        machine.line('ls /dev');
      }],
      ['command: ls (file, error)', () => {
        machine.line('ls /home/readme.txt');
        machine.line('ls /nosuch');
      }],
      ['command: cat (1,300 B, 2 files)', () => void machine.line('cat /home/data /home/readme.txt')],
      ['command: cat < file > file', () => void machine.line('cat < /home/data > /home/copy')],
      ['command: cat (tty until Ctrl-D)', () => {
        machine.line('cat');
        machine.line('a line for cat');
        machine.type('\x04');
      }],
      ['pipe: cat < file | cat | cat > file', () => void machine.line('cat < /home/data | cat | cat > /home/piped')],
      ['pipe: echo | hello | cat (built-in stage)', () => void machine.line('echo a b | hello 1 2 | cat')],
      ['pipe: fileop (SC-29 EBUSY), stage error', () => void machine.line('nosuch | fileop t /tmp/.pipe0 u /tmp/.pipe1 | cat')],
      ['command: ls -1 / and ls -1 /dev', () => {
        machine.line('ls -1 /');
        machine.line('ls -1 /dev');
      }],
      ['command: cp (1,300 B), cp (EBUSY)', () => {
        machine.line('cp /home/data /home/copy2');
        machine.line('cp /home/data /home/data');
      }],
      ['command: cp f /dev/led (close error)', () => void machine.line('cp /home/readme.txt /dev/led')],
      ['command: mkdir (2), rm (3, one error)', () => {
        machine.line('mkdir /home/w /home/w/x');
        machine.line('rm /home/copy2 /home/nosuch /home/piped');
      }],
      ['command: uname, uname > /dev/led', () => {
        machine.line('uname');
        machine.line('uname > /dev/led');
      }],
      ['command: grep (long line, 2 files)', () => {
        machine.line('grep ! /home/data');
        machine.line('grep a /home/lines /home/nosuch /home/lines');
      }],
      // アプリのスタックは場面ごとの最小の SP なので、コマンドごとに場面を分ける（Codex T3-m03）
      ['command: wc (total)', () => void machine.line('wc /home/lines /home/data')],
      ['command: head -n 2', () => void machine.line('head -n 2 /home/lines')],
      ['command: hexdump (2 files)', () => void machine.line('hexdump /home/lines /home/readme.txt')],
      ['command: head > /dev/led', () => void machine.line('head -n 1 /home/readme.txt > /dev/led')],
      ['pipe: cat | grep | wc', () => void machine.line('cat /home/lines /home/data | grep a | wc')],
      // サンプルアプリ（syscall.md の 8.1）
      ['sample: led (0-2, Ctrl-C)', () => {
        const { output } = runWithStatus(machine, 'led', breakAt(machine, led.symbol('_lrx_write_all'), 5));
        expect(output.endsWith('^C\nlrex:/$ ')).toBe(true);
      }],
      ['sample: guess (8 answers, 1 retry)', () => {
        for (const text of ['guess', 'y', 'y', 'n', 'x', 'n', 'y', 'n', 'n', 'n']) {
          machine.line(text);
        }
        expect(machine.board.leds.value).toBe(200);
      }],
      ['sample: memo (add, show)', () => {
        machine.line('memo buy milk');
        machine.line('memo');
      }],
      ['sample: primes 100', () => void machine.line('primes')],
      ['sample: primes x (EINVAL)', () => void machine.line('primes x')],
      // 最後に置く: FD 1 を /dev/led に差し替えたまま終わる
      ['C app: hello, output error (lrx_perror)', () => {
        const k = new Kernel(machine);
        expect(k.close(1)).toBe(0);
        expect(k.open('/dev/led', O.WRITE)).toBe(1);
        expect(machine.line('hello')).toBe('hello\nhello: Invalid argument\nlrex:/$ ');
      }],
    ];
    for (const [name, action] of scenes) {
      const used = measure(name, machine, action);
      expect(used, name).toBeGreaterThan(0);
      expect(used, name).toBeLessThanOrEqual(STACK_ALARM);
      expect(machine.spInApp, name).toBeGreaterThan(0);
      expect(machine.spOutside, name).toBe(0);
      const appUsed = machine.appStackUsedBySp();
      appMeasured.push([name, appUsed]);
      expect(appUsed, name).toBeGreaterThan(2); // main_returned の 2 B より深い
      expect(appUsed, name).toBeLessThanOrEqual(STACK_ALARM);
    }
    expect(machine.fs?.handles()).toEqual([]); // /dev/led は HostFS のハンドルを持たない
  });

  it('予期しない RST は、スタックを初めから使い直す（アプリの SP を使わない）', () => {
    const machine = tracked();
    machine.refillStack(true);
    machine.board.memory.load(0x0100, [0xFF]); // RST 38h
    machine.board.cpu.setState({ PC: 0x0100, SP: 0x9F00 });
    expect(machine.run().halted).toBe(true);
    const used = record('unexpected RST', machine);
    expect(used).toBeGreaterThan(0);
    expect(used).toBeLessThanOrEqual(STACK_ALARM);
    // 入口で SP を置き直すまでの数命令だけ、SP がアプリの領域にある（OS のスタックには数えない）
    expect(machine.spInApp).toBeGreaterThan(0);
    expect(machine.spInApp).toBeLessThanOrEqual(8);
    expect(machine.spOutside).toBe(0);
    // アプリの領域のスタックには、RST の戻り先（0x0101）の 2 バイトだけが積まれる
    expect(machine.board.memory.peek(0x9EFE)).toBe(0x01);
    expect(machine.board.memory.peek(0x9EFF)).toBe(0x01);
  });

  it('起動からすべての場面を通しても、スタックの領域を使い切らない', () => {
    // 埋め直さずに通す: いちばん深いところが、0xFC00（変数の領域との境）に届かない
    const machine = tracked();
    for (const [, action] of SCENES) {
      action(machine);
    }
    const used = record('whole session (boot and all scenes)', machine);
    expect(used).toBeLessThanOrEqual(STACK_ALARM);
    expect(machine.spOutside).toBe(0);
    expect(machine.board.memory.peek(KSTACK_START)).toBe(0xAA);
  });
});

describe('スタックの測り方そのもの（docs/architecture.md の AD-03）', () => {
  /** 入力待ちの machine に、0x0100 からのコードを置いて、SP が 0x0000 の状態から動かす。 */
  function runCode(code: readonly number[]): LrexMachine {
    const machine = tracked();
    machine.refillStack(true);
    machine.board.memory.load(0x0100, [...code]);
    machine.board.cpu.setState({ PC: 0x0100, SP: 0x0000 });
    expect(machine.run().halted).toBe(true);
    return machine;
  }

  it('SP を動かして場所を取っただけで、何も書かなくても、使用量に数える', () => {
    // ld hl,#0xFCFF / add hl,sp / ld sp,hl / halt — 769 B を取るが、1 バイトも書かない
    const machine = runCode([0x21, 0xFF, 0xFC, 0x39, 0xF9, 0x76]);
    expect(machine.stackUsedByFill()).toBe(0);
    expect(machine.stackUsedBySp()).toBe(769);
    expect(machine.stackUsed()).toBe(769);
    expect(machine.stackUsed()).toBeGreaterThan(STACK_ALARM);
  });

  it('SP を通さずにスタックの領域へ書いても、使用量に数える', () => {
    // ld a,#0x55 / ld (0xFD00),a / halt
    const machine = runCode([0x3E, 0x55, 0x32, 0x00, 0xFD, 0x76]);
    expect(machine.stackUsedBySp()).toBe(0);
    expect(machine.stackUsedByFill()).toBe(768);
    expect(machine.stackUsed()).toBe(768);
  });

  it('SP が変数の領域まで下がったら、1 KiB を超える使用量になる（あふれ）', () => {
    // ld sp,#0xFBFE / halt
    const machine = runCode([0x31, 0xFE, 0xFB, 0x76]);
    expect(machine.stackUsedBySp()).toBe(1026);
    expect(machine.stackUsed()).toBeGreaterThan(STACK_SIZE);
    expect(machine.spOutside).toBe(0);
  });

  it('SP が OS の変数とスタックの領域の外にある間は、OS のスタックに数えず、命令の数だけを数える', () => {
    // ld sp,#0x9F00 / push hl / pop hl / halt（アプリの領域）
    const application = runCode([0x31, 0x00, 0x9F, 0xE5, 0xE1, 0x76]);
    expect(application.stackUsedBySp()).toBe(0);
    expect(application.spInApp).toBe(4);
    expect(application.spOutside).toBe(0);
    // ld sp,#0xEFFF / halt（OS のコードの領域。OS のスタックでもアプリのスタックでもない: 誤った SP）
    const code = runCode([0x31, 0xFF, 0xEF, 0x76]);
    expect(code.stackUsedBySp()).toBe(0);
    expect(code.spOutside).toBe(2);
    expect(code.spInApp).toBe(0);
    // アプリの領域の境（0x00FF は 0 ページ、0x0100 と 0x9FFF はアプリ、0xA000 は OS のコード）
    // ld sp,#0x00FF / ld sp,#0x0100 / ld sp,#0x9FFF / ld sp,#0xA000 / halt
    const edges = runCode([0x31, 0xFF, 0x00, 0x31, 0x00, 0x01, 0x31, 0xFF, 0x9F, 0x31, 0x00, 0xA0, 0x76]);
    expect(edges.spInApp).toBe(2);
    expect(edges.spOutside).toBe(3);
    // ld sp,#0xF000 / halt（変数の領域の始まり。ここからは、あふれとして数える）
    expect(runCode([0x31, 0x00, 0xF0, 0x76]).stackUsedBySp()).toBe(4096);
  });

  it('埋めた値と同じ値を書いた場所は、埋めた値の測り方では見つからない（測り方の限界）', () => {
    // ld a,#0x55 / ld (0xFCFF),a / ld a,#0xAA / ld (0xFCFF),a / halt
    const machine = runCode([0x3E, 0x55, 0x32, 0xFF, 0xFC, 0x3E, 0xAA, 0x32, 0xFF, 0xFC, 0x76]);
    expect(machine.stackUsedByFill()).toBe(0);
    // 埋めた値と同じ 0xAAAA を push したときは、SP の測り方が補う
    const pushed = runCode([0x21, 0xAA, 0xAA, 0xE5, 0x76]); // ld hl,#0xAAAA / push hl / halt
    expect(pushed.stackUsedByFill()).toBe(0);
    expect(pushed.stackUsedBySp()).toBe(2);
    expect(pushed.stackUsed()).toBe(2);
  });

  it('push で積んだ分は、2 つの測り方が同じ値になる', () => {
    // ld hl,#0x1234 / push hl / push hl / push hl / halt
    const machine = runCode([0x21, 0x34, 0x12, 0xE5, 0xE5, 0xE5, 0x76]);
    expect(machine.stackUsedBySp()).toBe(6);
    expect(machine.stackUsedByFill()).toBe(6);
  });

  it('SP の記録は、trackStack を指定したときだけ使える', () => {
    const machine = new LrexMachine();
    expect(() => machine.stackUsedBySp()).toThrow('trackStack');
    expect(machine.stackUsed()).toBe(machine.stackUsedByFill());
  });
});
