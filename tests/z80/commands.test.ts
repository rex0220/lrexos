// 外部コマンド（C のアプリ）を、シェルの行で動かして確かめる（Phase 3: hello・ls・cat。Phase 4: リダイレクト・パイプ）。
//
// コマンドは make apps が作った build/bin/*.lrx を、HostFS の /bin に置いて使う。
// Phase 3 のテストの出力のエラーは、待っている OS の FD 1 を、k_close と k_open（直接呼ぶ）で差し替えて起こす
// （差し替えた FD は、行の前後の控えと後始末（AD-06）で、そのまま次の行にも残る。cat は終わる前に
// FD 1 を閉じるので、cat の出力をファイルに向けたボードは、その 1 行だけに使う）。リダイレクトの道は、
// リダイレクトの describe が、シェルの行のリダイレクトで確かめる（docs/architecture.md の 6.1）。
// パイプ（最後の describe）は、組み込みコマンドと hello・ls・cat と確認用のアプリ fileop を段に置き、一時ファイルの
// 名前と消す時を、段の後（command_cleanup の入口）と行の後の HostFS の状態と、OS の bios_fs_unlink の入口で確かめる。
// 終了の値は、program_exit に着いた時の HL で見る（シェルは終了コードを表示しない。要件 SH-06）。
// 本物の HostFS では起こせないエラー（opendir、readdir の途中、closedir、入力の read と close、FD 1 の close、
// 1 回だけの出力のエラー）は、アプリの libc の関数の入口で止めて、呼ばずに負の値を返したことにする
// （docs/architecture.md の 6.1。道具は tests/z80/commands.ts。grep・wc・head・hexdump は text-commands.test.ts）。
//
// docs/syscall.md の 8 章（hello、ls、cat、SC-21、SC-24、SC-31、SC-32）と 10 章（書き手は 1 つだけ、cat の順と停止、
// 出力のエラーの文、シェルとの一致）、docs/architecture.md の AD-31、要件 8.2、SH-03〜SH-05、ERR-03、ERR-05、CMD-03、
// FS-06、FS-07、FS-09。パイプは docs/architecture.md の AD-23・AD-24、docs/syscall.md の SC-29、要件 SH-07、TST-02 の 11。
import { describe, expect, it } from 'vitest';
import { O } from './bios';
import { cApp } from './apps';
import {
  breakAt,
  bytes,
  callReturn,
  failAt,
  fileDigests,
  fillFs,
  readFile,
  recordHl,
  replaceStdout,
  returnNow,
  runWithStatus,
  send,
} from './commands';
import { Kernel } from './kernel';
import { fsWithPrograms } from './lrx';
import { LrexMachine, PROMPT, VERSION, banner } from './machine';
import { HOST_FS_MAX_FILE_BYTES } from '@z80-lens/hostfs';
import type { HostFs } from '@z80-lens/hostfs';

const hello = cApp('bin', 'hello');
const ls = cApp('bin', 'ls');
const cat = cApp('bin', 'cat');
const fileop = cApp('test-apps', 'fileop');
const GREETING = 'Hello from a C application!';
const EIO = -5;
const EINTR = -4;
const ENOSPC = -28;

/** /bin に 3 本のコマンドを置き、files も置いた HostFS（/home/readme.txt は "hi\n"）。 */
function programs(files: Readonly<Record<string, ArrayLike<number>>> = {}): HostFs {
  return fsWithPrograms({ '/bin/hello': hello.lrx, '/bin/ls': ls.lrx, '/bin/cat': cat.lrx, ...files });
}

function boot(fs: HostFs = programs()): LrexMachine {
  return new LrexMachine({ hostFs: fs });
}

describe('hello（要件 8.2。docs/syscall.md の 8 章）', () => {
  it('あいさつの文を 1 行出して、0 で終わる', () => {
    const machine = boot();
    expect(runWithStatus(machine, 'hello')).toEqual({ output: `${GREETING}\n${PROMPT}`, status: 0 });
  });

  it('引数を 1 つずつ、打たれたままの文字列で、1 行ずつ出す（argv[0] は出さない。空の引数は空の行）', () => {
    const machine = boot();
    expect(runWithStatus(machine, 'hello a "b  c" \'\' x')).toEqual({ output: `${GREETING}\na\nb  c\n\nx\n${PROMPT}`, status: 0 });
    const many = '1 2 3 4 5 6 7 8 9 a b c d e f'; // コマンド名と合わせて 16 個（要件 MEM-05）
    expect(runWithStatus(machine, `hello ${many}`).output).toBe(`${GREETING}\n${many.split(' ').join('\n')}\n${PROMPT}`);
  });

  it('打ち方（/bin/hello、cd した先からの相対パス）によらず、同じに動く（AD-28）', () => {
    const machine = boot();
    const expected = `${GREETING}\nz\n`;
    expect(runWithStatus(machine, '/bin/hello z').output).toBe(`${expected}${PROMPT}`);
    expect(machine.line('cd /bin')).toBe('cd /bin\nlrex:/bin$ ');
    expect(runWithStatus(machine, './hello z').output).toBe(`${expected}lrex:/bin$ `);
  });

  it('出力のエラー: "hello: <文>" を FD 2 に出して、1 で終わる（SC-21、SC-31。名前は打ち方によらず hello）', () => {
    const machine = boot();
    // /dev/led は、最初の行（数でない）の LF の write が EINVAL（docs/syscall.md の 4.3。Phase 3 までは ENOSYS だった）
    replaceStdout(machine, '/dev/led', O.WRITE);
    expect(runWithStatus(machine, 'hello')).toEqual({ output: `hello: Invalid argument\n${PROMPT}`, status: 1 });
    expect(runWithStatus(machine, '/bin/hello a')).toEqual({ output: `hello: Invalid argument\n${PROMPT}`, status: 1 });
    expect(machine.board.leds.getState().value).toBe(0);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('容量を使い切った FS で、大きさ 0 のファイルへの出力は、"hello: No space left on device" で 1 で終わる', () => {
    const fs = programs({ '/home/f': [] });
    fillFs(fs);
    const machine = boot(fs);
    replaceStdout(machine, '/home/f', O.WRITE);
    expect(runWithStatus(machine, 'hello')).toEqual({ output: `hello: No space left on device\n${PROMPT}`, status: 1 });
    expect(readFile(fs, '/home/f')).toEqual(new Uint8Array());
    // 1 バイトの空きを作ると、1 バイトだけ書けて、次の write が ENOSPC になる（lrx_write_all が残りを書きに行く）
    expect(fs.writeFile('/home/fill0', new Uint8Array(readFile(fs, '/home/fill0').length - 1)).ok).toBe(true);
    expect(runWithStatus(machine, 'hello')).toEqual({ output: `hello: No space left on device\n${PROMPT}`, status: 1 });
    expect(readFile(fs, '/home/f')).toEqual(bytes('H'));
  });
});

describe('ls（要件 8.2、FS-07、CMD-03。docs/syscall.md の 8 章、SC-24、SC-32）', () => {
  it('ディレクトリの中の名前を、名前のバイト順に、2 つの空白で区切って 1 行に出す。引数が無ければカレントディレクトリ', () => {
    const machine = boot(programs({ '/home/b.txt': [], '/home/a.txt': [1], '/home/B': [], '/home/\u00e9': [] }));
    expect(runWithStatus(machine, 'ls')).toEqual({ output: `bin  dev  home\n${PROMPT}`, status: 0 });
    expect(runWithStatus(machine, 'ls /bin')).toEqual({ output: `cat  hello  ls\n${PROMPT}`, status: 0 });
    expect(runWithStatus(machine, 'ls /dev')).toEqual({ output: `dip  led  null  tty\n${PROMPT}`, status: 0 });
    // B（0x42）は a（0x61）より前、é（UTF-8 で 0xC3 0xA9。UART の 1 バイトずつの文字で見る）は最後
    const home = `B  a.txt  b.txt  readme.txt  \u00c3\u00a9\n`;
    expect(runWithStatus(machine, 'ls /home').output).toBe(`${home}${PROMPT}`);
    expect(machine.line('cd /home')).toBe('cd /home\nlrex:/home$ ');
    expect(runWithStatus(machine, 'ls')).toEqual({ output: `${home}lrex:/home$ `, status: 0 });
    expect(runWithStatus(machine, 'ls ..').output).toBe(`bin  dev  home\nlrex:/home$ `);
    expect(runWithStatus(machine, '/bin/ls /').output).toBe(`bin  dev  home\nlrex:/home$ `);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('空のディレクトリでは、何も出さない（LF も出さない）', () => {
    const machine = boot();
    expect(new Kernel(machine).mkdir('/home/empty')).toBe(0);
    expect(runWithStatus(machine, 'ls /home/empty')).toEqual({ output: PROMPT, status: 0 });
  });

  it('ファイルとデバイスは、打たれたままの引数と LF を出し、開かない', () => {
    const machine = boot();
    const opened = failAt(machine, ls, '_opendir', 0, 0);
    for (const path of ['/home/readme.txt', '/dev/led', '/dev/led/', '/home/../home/readme.txt']) {
      expect(runWithStatus(machine, `ls ${path}`, opened.hooks), path).toEqual({ output: `${path}\n${PROMPT}`, status: 0 });
    }
    expect(machine.line('cd /home')).toBe('cd /home\nlrex:/home$ ');
    for (const path of ['readme.txt', './readme.txt', '../home/readme.txt']) {
      expect(runWithStatus(machine, `ls ${path}`, opened.hooks), path).toEqual({ output: `${path}\nlrex:/home$ `, status: 0 });
    }
    expect(opened.seen.count).toBe(0);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('無いパスは ENOENT。パスが 2 つ以上（-1 は数えない）は、stat の前に EINVAL。どれも 1 で終わる（SC-24、CMD-03）', () => {
    const machine = boot();
    const enoent = { output: `ls: No such file or directory\n${PROMPT}`, status: 1 };
    const einval = { output: `ls: Invalid argument\n${PROMPT}`, status: 1 };
    expect(runWithStatus(machine, 'ls /nosuch')).toEqual(enoent);
    expect(runWithStatus(machine, 'ls ""')).toEqual(enoent); // 空のパス
    // 最初の引数でない -1 と、-1 でない - の引数は、名前（CMD-03。Phase 3 は、最初の -1 も名前だった）
    expect(runWithStatus(machine, 'ls -1 -1')).toEqual(enoent);
    expect(runWithStatus(machine, 'ls -l')).toEqual(enoent);
    expect(runWithStatus(machine, 'ls -1x')).toEqual(enoent);
    const stats = failAt(machine, ls, '_stat', 0, 0);
    expect(runWithStatus(machine, 'ls / /bin', stats.hooks)).toEqual(einval);
    expect(runWithStatus(machine, 'ls /nosuch /x', stats.hooks)).toEqual(einval);
    expect(runWithStatus(machine, 'ls -1 / /bin', stats.hooks)).toEqual(einval);
    expect(runWithStatus(machine, 'ls / -1', stats.hooks)).toEqual(einval);
    expect(stats.seen.count).toBe(0); // 何も調べずに終わった
  });

  it('readdir のエラー: 名前を出した後なら、行を LF で終えてから文を出す。1 で終わる（SC-32）', () => {
    const machine = boot();
    const second = failAt(machine, ls, '_readdir', 2, EIO);
    expect(runWithStatus(machine, 'ls /', second.hooks)).toEqual({ output: `bin\nls: I/O error\n${PROMPT}`, status: 1 });
    expect(second.seen.count).toBe(2); // その後は読まない
    const first = failAt(machine, ls, '_readdir', 1, EIO);
    expect(runWithStatus(machine, 'ls /', first.hooks)).toEqual({ output: `ls: I/O error\n${PROMPT}`, status: 1 });
    expect(machine.fs?.handles()).toEqual([]); // 開いたディレクトリは OS が閉じた
  });

  it('opendir のエラーは、その文を出して 1 で終わる（readdir を呼ばない）', () => {
    const machine = boot();
    const opening = failAt(machine, ls, '_opendir', 1, EIO);
    const reads = failAt(machine, ls, '_readdir', 0, 0);
    expect(runWithStatus(machine, 'ls /', new Map([...opening.hooks, ...reads.hooks]))).toEqual({
      output: `ls: I/O error\n${PROMPT}`,
      status: 1,
    });
    expect(opening.seen.count).toBe(1);
    expect(reads.seen.count).toBe(0);
  });

  it('closedir のエラーは、一覧の後に文を出して 1 で終わる', () => {
    const machine = boot();
    const closing = failAt(machine, ls, '_closedir', 1, EIO);
    expect(runWithStatus(machine, 'ls /', closing.hooks)).toEqual({ output: `bin  dev  home\nls: I/O error\n${PROMPT}`, status: 1 });
  });

  it('出力のエラーは、その場で文を出して 1 で終わる（SC-21。続きを読まない）', () => {
    // 最初の write から失敗する出力: 容量を使い切った FS の、大きさ 0 のファイル
    const fs = programs({ '/home/f': [] });
    fillFs(fs);
    const machine = boot(fs);
    replaceStdout(machine, '/home/f', O.WRITE);
    const reads = failAt(machine, ls, '_readdir', 0, 0);
    expect(runWithStatus(machine, 'ls /', reads.hooks)).toEqual({ output: `ls: No space left on device\n${PROMPT}`, status: 1 });
    expect(reads.seen.count).toBe(1);
    expect(runWithStatus(machine, 'ls /home/readme.txt')).toEqual({ output: `ls: No space left on device\n${PROMPT}`, status: 1 });
  });

  it('出力のエラーが 1 回だけでも、そこで止まる（区切りの空白、ファイルの名前。SC-21）', () => {
    const machine = boot();
    const separator = failAt(machine, ls, '_lrx_write_all', 2, EIO); // "bin" の次の "  "
    expect(runWithStatus(machine, 'ls /', separator.hooks)).toEqual({ output: `binls: I/O error\n${PROMPT}`, status: 1 });
    const name = failAt(machine, ls, '_lrx_write_all', 1, EIO); // ファイルの名前（LF は書かない）
    expect(runWithStatus(machine, 'ls /home/readme.txt', name.hooks)).toEqual({ output: `ls: I/O error\n${PROMPT}`, status: 1 });
  });

  it('readdir のエラーの前の LF を書けなければ、出力のエラーの文を出す（SC-32）', () => {
    const fs = programs({ '/home/f': [] });
    fillFs(fs, 3); // "bin" だけが入る
    const machine = boot(fs);
    replaceStdout(machine, '/home/f', O.WRITE);
    const second = failAt(machine, ls, '_readdir', 2, EIO);
    expect(runWithStatus(machine, 'ls /', second.hooks)).toEqual({ output: `ls: No space left on device\n${PROMPT}`, status: 1 });
    expect(readFile(fs, '/home/f')).toEqual(bytes('bin'));
  });
});

describe('cat（要件 8.2、FS-06。docs/syscall.md の 8 章「cat・cp の写し方」）', () => {
  it('ファイルの内容を、引数の順に出して、0 で終わる', () => {
    const machine = boot(programs({ '/home/a': bytes('A\n'), '/home/b': bytes('BB\n'), '/home/empty': [] }));
    expect(runWithStatus(machine, 'cat /home/readme.txt')).toEqual({ output: `hi\n${PROMPT}`, status: 0 });
    expect(runWithStatus(machine, 'cat /home/a /home/empty /home/b /home/a')).toEqual({ output: `A\nBB\nA\n${PROMPT}`, status: 0 });
    expect(machine.line('cd /home')).toBe('cd /home\nlrex:/home$ ');
    expect(runWithStatus(machine, 'cat b ./a ../home/b')).toEqual({ output: `BB\nA\nBB\nlrex:/home$ `, status: 0 });
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('入力を 1 つずつ閉じるので、15 個のファイルを出せる。写し終えたら FD 1 を閉じる', () => {
    const machine = boot(programs({ '/home/a': bytes('a') }));
    const closes = recordHl(machine, cat, '_close');
    const files = Array.from({ length: 15 }, () => '/home/a').join(' ');
    expect(runWithStatus(machine, `cat ${files}`, closes.hooks)).toEqual({ output: `${'a'.repeat(15)}${PROMPT}`, status: 0 });
    expect(closes.values).toEqual([...new Array<number>(15).fill(3), 1]);
  });

  it.each([0, 1, 511, 512, 513, 1300, 40_000])('%i バイトのバイナリを、そのまま写す', (size) => {
    const data = Uint8Array.from({ length: size }, (_, index) => (index * 7 + (index >> 8)) & 0xff);
    const fs = programs({ '/home/data': data, '/home/out': [] });
    const machine = boot(fs);
    replaceStdout(machine, '/home/out', O.WRITE);
    expect(runWithStatus(machine, 'cat /home/data')).toEqual({ output: PROMPT, status: 0 });
    expect(readFile(fs, '/home/out')).toEqual(data);
  });

  it('引数が無ければ、標準入力を、行の先頭の Ctrl-D（EOF）まで出す。FD 0 は閉じない', () => {
    const machine = boot();
    const closes = recordHl(machine, cat, '_close');
    expect(send(machine, 'cat\r', closes.hooks)).toEqual({ output: 'cat\n', status: undefined });
    expect(send(machine, 'one\r', closes.hooks)).toEqual({ output: 'one\none\n', status: undefined });
    expect(send(machine, 'two words\r', closes.hooks)).toEqual({ output: 'two words\ntwo words\n', status: undefined });
    expect(send(machine, '\x04', closes.hooks)).toEqual({ output: PROMPT, status: 0 });
    expect(closes.values).toEqual([1]);
  });

  it('最初のエラーで文を出して 1 で終わり、残りの引数は処理しない（無いファイル、ディレクトリ）', () => {
    const machine = boot(programs({ '/home/a': bytes('A\n'), '/home/c': bytes('C\n') }));
    const opens = failAt(machine, cat, '_open', 0, 0);
    expect(runWithStatus(machine, 'cat /home/a /home/missing /home/c', opens.hooks)).toEqual({
      output: `A\ncat: No such file or directory\n${PROMPT}`,
      status: 1,
    });
    expect(opens.seen.count).toBe(2);
    expect(runWithStatus(machine, 'cat /home')).toEqual({ output: `cat: Is a directory\n${PROMPT}`, status: 1 });
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('入力の read と close のエラーも、文を出して 1 で終わり、残りの引数は処理しない', () => {
    const machine = boot(programs({ '/home/a': bytes('A\n'), '/home/c': bytes('C\n') }));
    const closing = failAt(machine, cat, '_close', 1, EIO);
    expect(runWithStatus(machine, 'cat /home/a /home/c', closing.hooks)).toEqual({ output: `A\ncat: I/O error\n${PROMPT}`, status: 1 });
    expect(closing.seen.count).toBe(1); // FD 1 も閉じない
    const reading = failAt(machine, cat, '_read', 2, EIO);
    expect(runWithStatus(machine, 'cat /home/a /home/c', reading.hooks)).toEqual({ output: `A\ncat: I/O error\n${PROMPT}`, status: 1 });
    expect(machine.fs?.handles()).toEqual([]); // 開いていた入力は OS が閉じた
  });

  it('FD 1 の close のエラーも、文を出して 1 で終わる（出力の最後のエラー）', () => {
    const machine = boot(programs({ '/home/a': bytes('A\n') }));
    const closing = failAt(machine, cat, '_close', 2, EIO); // 1 回目は入力、2 回目が FD 1
    expect(runWithStatus(machine, 'cat /home/a', closing.hooks)).toEqual({ output: `A\ncat: I/O error\n${PROMPT}`, status: 1 });
    expect(closing.seen.count).toBe(2);
  });

  it('1 回の read には 512 バイトを求める（ファイルと標準入力。docs/syscall.md の 8 章）', () => {
    const lengths = (machine: LrexMachine): { hooks: Map<number, () => void>; values: number[] } => {
      const values: number[] = [];
      const hooks = new Map([
        [
          cat.symbol('_read'),
          () => {
            const { SP } = machine.board.cpu.getState();
            const [low = 0, high = 0] = machine.peek((SP + 2) & 0xffff, 2); // 3 つ目の引数（スタック）
            values.push(low | (high << 8));
          },
        ],
      ]);
      return { hooks, values };
    };
    const file = boot(programs({ '/home/data': new Uint8Array(1300) }));
    replaceStdout(file, '/dev/null', O.WRITE);
    const fromFile = lengths(file);
    expect(runWithStatus(file, 'cat /home/data', fromFile.hooks)).toEqual({ output: PROMPT, status: 0 });
    expect(fromFile.values).toEqual([512, 512, 512, 512]); // 512・512・276・0 バイトが返る
    const tty = boot();
    const fromTty = lengths(tty);
    expect(send(tty, 'cat\r', fromTty.hooks).output).toBe('cat\n');
    expect(send(tty, 'one\r', fromTty.hooks).output).toBe('one\none\n');
    expect(send(tty, '\x04', fromTty.hooks)).toEqual({ output: PROMPT, status: 0 });
    expect(fromTty.values).toEqual([512, 512]);
  });

  it('出力のエラーは、その場で文を出して 1 で終わる（SC-21）', () => {
    const machine = boot();
    replaceStdout(machine, '/dev/led', O.WRITE);
    expect(runWithStatus(machine, 'cat /home/readme.txt')).toEqual({ output: `cat: Invalid argument\n${PROMPT}`, status: 1 });
  });

  it.each([255, 256, 257])('空きが %i バイトのとき、512 バイトのファイルは書けた分を残して、ENOSPC で 1 で終わる（FS-06）', (free) => {
    const data = Uint8Array.from({ length: 512 }, (_, index) => index & 0xff);
    const fs = programs({ '/home/data': data, '/home/out': [] });
    fillFs(fs, free);
    const others = fileDigests(fs, ['/home/out']);
    const machine = boot(fs);
    replaceStdout(machine, '/home/out', O.WRITE);
    expect(runWithStatus(machine, 'cat /home/data')).toEqual({ output: `cat: No space left on device\n${PROMPT}`, status: 1 });
    expect(readFile(fs, '/home/out')).toEqual(data.slice(0, free));
    expect(fileDigests(fs, ['/home/out'])).toEqual(others); // 元のファイルも、ほかのファイルも、変わらない
  });
});

describe('外部コマンドのリダイレクト（要件 SH-03、FS-09、ERR-05。docs/architecture.md の AD-31、docs/syscall.md の 10 章）', () => {
  it('入力は FD 0、出力は FD 1 になる。名前は引数に数えない。終わったら tty に戻り、ハンドルは残らない', () => {
    const fs = programs();
    const machine = boot(fs);
    expect(runWithStatus(machine, 'cat < /home/readme.txt')).toEqual({ output: `hi\n${PROMPT}`, status: 0 });
    expect(runWithStatus(machine, 'cat /home/readme.txt > /home/out')).toEqual({ output: PROMPT, status: 0 });
    expect(runWithStatus(machine, 'hello a >> /home/out b')).toEqual({ output: PROMPT, status: 0 });
    expect(runWithStatus(machine, 'cat>/home/copy</home/out')).toEqual({ output: PROMPT, status: 0 });
    expect(runWithStatus(machine, 'ls /home > /home/list')).toEqual({ output: PROMPT, status: 0 });
    expect(runWithStatus(machine, 'hello')).toEqual({ output: `${GREETING}\n${PROMPT}`, status: 0 });
    expect(new TextDecoder().decode(readFile(fs, '/home/out'))).toBe(`hi\n${GREETING}\na\nb\n`);
    expect(readFile(fs, '/home/copy')).toEqual(readFile(fs, '/home/out'));
    expect(new TextDecoder().decode(readFile(fs, '/home/list'))).toBe('copy  list  out  readme.txt\n');
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('tty から読んでファイルへ書く（エコーは tty に出る）。Ctrl-C でも、書けた分が残り、ハンドルは残らない', () => {
    const fs = programs();
    const machine = boot(fs);
    expect(send(machine, 'cat > /home/typed\r')).toEqual({ output: 'cat > /home/typed\n', status: undefined });
    expect(send(machine, 'one\r')).toEqual({ output: 'one\n', status: undefined });
    expect(send(machine, '\x04')).toEqual({ output: PROMPT, status: 0 });
    expect(new TextDecoder().decode(readFile(fs, '/home/typed'))).toBe('one\n');
    expect(send(machine, 'cat >> /home/typed\r').output).toBe('cat >> /home/typed\n');
    expect(send(machine, 'two\r').output).toBe('two\n');
    expect(machine.sendBreak()).toBe(`^C\n${PROMPT}`);
    expect(new TextDecoder().decode(readFile(fs, '/home/typed'))).toBe('one\ntwo\n');
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('書き手は 1 つだけ: cat < a > a・cat < a >> a は実行されず、a は変わらない', () => {
    const fs = programs({ '/home/a': bytes('A\n') });
    const machine = boot(fs);
    expect(runWithStatus(machine, 'cat < /home/a > /home/a')).toEqual({ output: `cat: Resource busy\n${PROMPT}`, status: undefined });
    expect(runWithStatus(machine, 'cat < /home/a >> /home/a')).toEqual({ output: `cat: Resource busy\n${PROMPT}`, status: undefined });
    expect(readFile(fs, '/home/a')).toEqual(bytes('A\n'));
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('書き手は 1 つだけ: cat a >> a・cat ./a >> a は EBUSY で終わり、a は変わらない', () => {
    const fs = programs({ '/home/a': bytes('A\n') });
    const machine = boot(fs);
    expect(runWithStatus(machine, 'cat /home/a >> /home/a')).toEqual({ output: `cat: Resource busy\n${PROMPT}`, status: 1 });
    expect(machine.line('cd /home')).toBe('cd /home\nlrex:/home$ ');
    expect(runWithStatus(machine, 'cat ./a >> a')).toEqual({ output: `cat: Resource busy\nlrex:/home$ `, status: 1 });
    expect(readFile(fs, '/home/a')).toEqual(bytes('A\n'));
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('書き手は 1 つだけ: cat a b >> b は a の分を足した後に EBUSY。cat a b c >> b も同じで、c は足されない', () => {
    const fs = programs({ '/home/a': bytes('A\n'), '/home/b': bytes('B\n'), '/home/c': bytes('C\n') });
    const machine = boot(fs);
    expect(runWithStatus(machine, 'cat /home/a /home/b >> /home/b')).toEqual({ output: `cat: Resource busy\n${PROMPT}`, status: 1 });
    expect(readFile(fs, '/home/b')).toEqual(bytes('B\nA\n'));
    expect(runWithStatus(machine, 'cat /home/a /home/b /home/c >> /home/b')).toEqual({
      output: `cat: Resource busy\n${PROMPT}`,
      status: 1,
    });
    expect(readFile(fs, '/home/b')).toEqual(bytes('B\nA\nA\n'));
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('書き手は 1 つだけ: cat a > a は、シェルが a を空にした後、cat が EBUSY で終わる', () => {
    const fs = programs({ '/home/a': bytes('A\n') });
    const machine = boot(fs);
    expect(runWithStatus(machine, 'cat /home/a > /home/a')).toEqual({ output: `cat: Resource busy\n${PROMPT}`, status: 1 });
    expect(readFile(fs, '/home/a')).toEqual(new Uint8Array());
  });

  it('書き手は 1 つだけ: cat x > /bin/cat は、/bin/cat を空にした後、ローダーの open が EBUSY で、実行されない', () => {
    const fs = programs({ '/home/x': bytes('X\n') });
    const machine = boot(fs);
    expect(runWithStatus(machine, 'cat /home/x > /bin/cat')).toEqual({ output: `cat: Resource busy\n${PROMPT}`, status: undefined });
    expect(readFile(fs, '/bin/cat')).toEqual(new Uint8Array());
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('cat a missing c > out は、out に a だけが残り、ENOENT の文が出て、c は処理されない', () => {
    const fs = programs({ '/home/a': bytes('A\n'), '/home/c': bytes('C\n') });
    const machine = boot(fs);
    expect(runWithStatus(machine, 'cat /home/a /home/missing /home/c > /home/out')).toEqual({
      output: `cat: No such file or directory\n${PROMPT}`,
      status: 1,
    });
    expect(readFile(fs, '/home/out')).toEqual(bytes('A\n'));
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('開けなければ実行しない（入力を開いた後の出力の誤りでも、入力は閉じる）。無いコマンドも、先に出力を空にする', () => {
    const fs = programs({ '/home/f': bytes('old\n') });
    const machine = boot(fs);
    expect(runWithStatus(machine, 'hello < /home/readme.txt > /nosuch/out')).toEqual({
      output: `hello: No such file or directory\n${PROMPT}`,
      status: undefined,
    });
    expect(runWithStatus(machine, 'hello > /home/new < /nosuch')).toEqual({
      output: `hello: No such file or directory\n${PROMPT}`,
      status: undefined,
    });
    expect(fs.stat('/home/new').ok).toBe(false);
    expect(runWithStatus(machine, 'nosuch > /home/f')).toEqual({ output: `nosuch: No such file or directory\n${PROMPT}`, status: undefined });
    expect(readFile(fs, '/home/f')).toEqual(new Uint8Array());
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('容量を使い切った FS で、大きさ 0 のファイル f へ向けると、コマンドの write が ENOSPC（組み込みコマンドと同じ文）', () => {
    const fs = programs({ '/home/f': [] });
    fillFs(fs);
    const machine = boot(fs);
    // リダイレクトの open とコマンドの起動は成功し（終了の値が返る）、ENOSPC を返したのはコマンドの write
    expect(runWithStatus(machine, 'hello > /home/f')).toEqual({ output: `hello: No space left on device\n${PROMPT}`, status: 1 });
    expect(runWithStatus(machine, 'ls / > /home/f')).toEqual({ output: `ls: No space left on device\n${PROMPT}`, status: 1 });
    expect(runWithStatus(machine, 'echo hi > /home/f')).toEqual({ output: `echo: No space left on device\n${PROMPT}`, status: undefined });
    expect(readFile(fs, '/home/f')).toEqual(new Uint8Array());
    expect(machine.fs?.handles()).toEqual([]);
  });
});

describe('パイプ（要件 SH-07、TST-02 の 11。docs/architecture.md の AD-23・AD-24、docs/syscall.md の SC-29）', () => {
  /** /tmp を持ち、/bin に hello・ls・cat・fileop と files を置いた HostFS。 */
  function pipes(files: Readonly<Record<string, ArrayLike<number>>> = {}): HostFs {
    return fsWithPrograms(
      { '/bin/hello': hello.lrx, '/bin/ls': ls.lrx, '/bin/cat': cat.lrx, '/bin/fileop': fileop.lrx, ...files },
      ['/tmp'],
    );
  }

  /** /tmp の名前（並べたもの）。/tmp が無ければ空。 */
  function tmpNames(fs: HostFs): string[] {
    const list = fs.list('/tmp');
    return list.ok ? list.value.map((entry) => entry.name).sort() : [];
  }

  function text(fs: HostFs, path: string): string {
    return new TextDecoder().decode(readFile(fs, path));
  }

  /** 番地 address から NUL の前までの文字列。 */
  function cstringAt(machine: LrexMachine, address: number): string {
    const bytes = machine.peek(address, 128);
    return String.fromCharCode(...bytes.slice(0, bytes.indexOf(0)));
  }

  /**
   * 段の後（command_cleanup の入口）ごとに「/tmp の名前/HostFS のハンドルの数」を、OS の bios_fs_unlink の入口ごとに
   * パス（HL。abi-z80.md 2.2）を記録する。
   */
  function watch(machine: LrexMachine, fs: HostFs) {
    const stages: string[] = [];
    const unlinks: string[] = [];
    const hooks = new Map<number, () => void>([
      [machine.symbol('_command_cleanup'), () => stages.push(`${tmpNames(fs).join(',')}/${fs.handles().length}`)],
      [
        machine.symbol('_bios_fs_unlink'),
        () => {
          const state = machine.board.cpu.getState();
          unlinks.push(cstringAt(machine, (state.H << 8) | state.L));
        },
      ],
    ]);
    return { hooks, stages, unlinks };
  }

  it('2 段・3 段・4 段。組み込みコマンドと外部コマンドの組み合わせ。行の後に一時ファイルとハンドルが残らない', () => {
    const fs = pipes();
    const machine = boot(fs);
    expect(runWithStatus(machine, 'hello | cat').output).toBe(`${GREETING}\n${PROMPT}`);
    expect(runWithStatus(machine, 'hello a "b c" | cat | cat').output).toBe(`${GREETING}\na\nb c\n${PROMPT}`);
    expect(runWithStatus(machine, 'cat /home/readme.txt | cat | cat | cat').output).toBe(`hi\n${PROMPT}`);
    expect(runWithStatus(machine, 'echo one  two | cat').output).toBe(`one two\n${PROMPT}`);
    expect(runWithStatus(machine, 'pwd | cat | cat').output).toBe(`/\n${PROMPT}`);
    expect(runWithStatus(machine, 'hello | echo z').output).toBe(`z\n${PROMPT}`);
    expect(runWithStatus(machine, 'ls / | cat').output).toBe(`bin  dev  home  tmp\n${PROMPT}`);
    // 一時ファイルの名前は約束しないが、前の段からは見える（AD-23）
    expect(runWithStatus(machine, 'ls /tmp | cat').output).toBe(`.pipe0\n${PROMPT}`);
    const help = runWithStatus(machine, 'help | cat').output;
    expect(help).toContain('Redirection and pipes:\n  command < file   command > file   command >> file\n  command | command\n');
    expect(help.endsWith(`\n${PROMPT}`)).toBe(true);
    expect(tmpNames(fs)).toEqual([]);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('一時ファイルは、無い名前の最小を作り、読み終えたらすぐ消す（4 段では .pipe0・.pipe1・.pipe0）', () => {
    const fs = pipes();
    const machine = boot(fs);
    const { hooks, stages, unlinks } = watch(machine, fs);
    expect(runWithStatus(machine, 'hello a | cat | cat | cat', hooks).output).toBe(`${GREETING}\na\n${PROMPT}`);
    // 後始末の前のハンドル: cat は終わる前に FD 1 を閉じるので、読んでいる一時ファイルの 1 つだけ
    expect(stages).toEqual(['.pipe0/1', '.pipe0,.pipe1/1', '.pipe0,.pipe1/1', '.pipe0/1']);
    expect(unlinks).toEqual(['/tmp/.pipe0', '/tmp/.pipe1', '/tmp/.pipe0']);
    expect(tmpNames(fs)).toEqual([]);
  });

  it('後の段の出力が、前の段の出力より短くても、古い中身は残らない', () => {
    const fs = pipes({ '/home/long': bytes('a long line of text\n') });
    const machine = boot(fs);
    expect(runWithStatus(machine, 'cat /home/long | cat | echo s | cat | cat').output).toBe(`s\n${PROMPT}`);
    expect(runWithStatus(machine, 'cat /home/long | cat | hello | cat').output).toBe(`${GREETING}\n${PROMPT}`);
    expect(tmpNames(fs)).toEqual([]);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('最初の段の < と、最後の段の >・>>。出力のファイルは前の段から見えない', () => {
    const fs = pipes();
    const machine = boot(fs);
    expect(runWithStatus(machine, 'cat < /home/readme.txt | cat > /home/out').output).toBe(PROMPT);
    expect(runWithStatus(machine, 'hello x | cat >> /home/out').output).toBe(PROMPT);
    expect(runWithStatus(machine, '< /home/readme.txt cat | cat | cat >> /home/out').output).toBe(PROMPT);
    expect(text(fs, '/home/out')).toBe(`hi\n${GREETING}\nx\nhi\n`);
    // 前の段の fileop には、保留の出力が FD 3 として見えない（FD 3 を閉じると EBADF）
    expect(runWithStatus(machine, 'fileop c 3 | cat > /home/out').output).toBe(`c 3: Bad file descriptor\n${PROMPT}`);
    expect(text(fs, '/home/out')).toBe('');
    expect(tmpNames(fs)).toEqual([]);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('cat a | cat > a は、a を空にした後、最初の段が EBUSY。cat < a | cat > a は、どの段も実行しない', () => {
    const fs = pipes({ '/home/a': bytes('A\n'), '/home/b': bytes('B\n') });
    const machine = boot(fs);
    expect(runWithStatus(machine, 'cat /home/a | cat > /home/a')).toEqual({ output: `cat: Resource busy\n${PROMPT}`, status: 0 });
    expect(text(fs, '/home/a')).toBe('');
    expect(runWithStatus(machine, 'cat < /home/b | cat > /home/b')).toEqual({ output: `cat: Resource busy\n${PROMPT}`, status: undefined });
    expect(text(fs, '/home/b')).toBe('B\n');
    expect(tmpNames(fs)).toEqual([]);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('前の段が失敗しても、次の段を実行する（終了コードは出さない）', () => {
    const fs = pipes();
    const machine = boot(fs);
    expect(runWithStatus(machine, 'cat /nosuch | hello')).toEqual({
      output: `cat: No such file or directory\n${GREETING}\n${PROMPT}`,
      status: 0,
    });
    expect(runWithStatus(machine, 'nosuch | echo b').output).toBe(`nosuch: No such file or directory\nb\n${PROMPT}`);
    expect(runWithStatus(machine, 'echo a | /home/readme.txt | cat').output).toBe(`/home/readme.txt: Exec format error\n${PROMPT}`);
    expect(tmpNames(fs)).toEqual([]);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('行の誤り・段の中の cd と reboot・開けないリダイレクトは、どの段も実行せず、一時ファイルも作らない', () => {
    const fs = pipes();
    const machine = boot(fs);
    const { hooks, stages, unlinks } = watch(machine, fs);
    const refused: readonly (readonly [string, string])[] = [
      ['hello | | cat', 'lrex: missing command'],
      ['hello |', 'lrex: missing command'],
      ['| cat', 'lrex: missing command'],
      ['hello | cat < /home/readme.txt', 'lrex: too many redirections'],
      ['hello > /home/x | cat', 'lrex: too many redirections'],
      ['hello | cat >', 'lrex: missing file name'],
      ['hello | cd /home', 'lrex: cd: not allowed in a pipeline'],
      ['reboot | cat', 'lrex: reboot: not allowed in a pipeline'],
      ['hello < /nosuch | cat', 'hello: No such file or directory'],
      ['hello | cat > /nosuch/out', 'cat: No such file or directory'],
      ['hello | cat >> /home', 'cat: Is a directory'],
    ];
    for (const [line, message] of refused) {
      expect(runWithStatus(machine, line, hooks), line).toEqual({ output: `${message}\n${PROMPT}`, status: undefined });
    }
    // 開けないリダイレクトの 3 行だけが、後始末を通る（一時ファイルは無い）
    expect(stages).toEqual(['/0', '/0', '/0']);
    expect(unlinks).toEqual([]);
    expect(fs.stat('/home/x').ok).toBe(false);
    expect(machine.line('pwd')).toBe(`pwd\n/\n${PROMPT}`);
  });

  it('/tmp にある利用者のファイルは、使わず、壊さない。10 個ともあれば lrex: pipe: File exists', () => {
    const fs = pipes({ '/tmp/.pipe0': bytes('user0'), '/tmp/.pipe2': bytes('user2') });
    const machine = boot(fs);
    const { hooks, stages, unlinks } = watch(machine, fs);
    expect(runWithStatus(machine, 'hello | cat | cat', hooks).output).toBe(`${GREETING}\n${PROMPT}`);
    expect(stages).toEqual(['.pipe0,.pipe1,.pipe2/1', '.pipe0,.pipe1,.pipe2,.pipe3/1', '.pipe0,.pipe2,.pipe3/1']);
    expect(unlinks).toEqual(['/tmp/.pipe1', '/tmp/.pipe3']);
    expect(text(fs, '/tmp/.pipe0')).toBe('user0');
    expect(text(fs, '/tmp/.pipe2')).toBe('user2');
    for (const number of [1, 3, 4, 5, 6, 7, 8, 9]) {
      expect(fs.writeFile(`/tmp/.pipe${number}`, bytes(`user${number}`)).ok).toBe(true);
    }
    expect(runWithStatus(machine, 'hello | cat')).toEqual({ output: `lrex: pipe: File exists\n${PROMPT}`, status: undefined });
    expect(tmpNames(fs)).toHaveLength(10);
    expect(text(fs, '/tmp/.pipe9')).toBe('user9');
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('守るのは、シェルがその行で作った一時ファイルだけ。同じ形の名前の利用者のファイルは、段のコマンドで消せる（SC-29。manual.md 4.2。Codex E1-C01）', () => {
    const fs = pipes({ '/tmp/.pipe0': bytes('user0'), '/bin/rm': cApp('bin', 'rm').lrx });
    const machine = boot(fs);
    // シェルは .pipe1 を作って守る。rm が指す .pipe0 は利用者のファイルなので、消える
    expect(runWithStatus(machine, 'echo a | rm /tmp/.pipe0')).toEqual({ output: PROMPT, status: 0 });
    expect(tmpNames(fs)).toEqual([]);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('.pipe0〜.pipe7 があれば、4 段の行は .pipe8・.pipe9・.pipe8。.pipe0〜.pipe8 があれば、2 段目で File exists', () => {
    const users = (last: number) =>
      Object.fromEntries(Array.from({ length: last + 1 }, (_, number) => [`/tmp/.pipe${number}`, bytes(`user${number}`)]));
    const fs = pipes(users(7));
    const machine = boot(fs);
    const { hooks, unlinks } = watch(machine, fs);
    expect(runWithStatus(machine, 'hello | cat | cat | cat', hooks).output).toBe(`${GREETING}\n${PROMPT}`);
    expect(unlinks).toEqual(['/tmp/.pipe8', '/tmp/.pipe9', '/tmp/.pipe8']);
    expect(tmpNames(fs)).toHaveLength(8);
    const full = pipes(users(8));
    const second = boot(full);
    const watched = watch(second, full);
    expect(runWithStatus(second, 'hello | cat | cat > /home/out', watched.hooks)).toEqual({
      output: `lrex: pipe: File exists\n${PROMPT}`,
      status: 0,
    });
    // 1 段目（出力は .pipe9）の後始末と、2 段目の準備の失敗の後始末。.pipe9 は行の終わりに消し、保留の出力も閉じた
    const all = Array.from({ length: 10 }, (_, number) => `.pipe${number}`).join(',');
    expect(watched.stages).toEqual([`${all}/2`, `${all}/2`]);
    expect(watched.unlinks).toEqual(['/tmp/.pipe9']);
    expect(text(full, '/tmp/.pipe8')).toBe('user8');
    expect(tmpNames(full)).toHaveLength(9);
    expect(second.fs?.handles()).toEqual([]);
  });

  it('一時ファイルを作れない: /tmp が無い（ENOENT）、/tmp がファイル（ENOTDIR）、HostFS が無い（EIO）。1 段の行は動く', () => {
    const fs = fsWithPrograms({ '/bin/hello': hello.lrx, '/bin/cat': cat.lrx });
    const machine = boot(fs);
    expect(runWithStatus(machine, 'hello | cat')).toEqual({
      output: `lrex: pipe: No such file or directory\n${PROMPT}`,
      status: undefined,
    });
    expect(runWithStatus(machine, 'hello').output).toBe(`${GREETING}\n${PROMPT}`);
    expect(machine.fs?.handles()).toEqual([]);
    expect(fs.writeFile('/tmp', bytes('a file')).ok).toBe(true);
    expect(runWithStatus(machine, 'echo a | cat')).toEqual({ output: `lrex: pipe: Not a directory\n${PROMPT}`, status: undefined });
    expect(text(fs, '/tmp')).toBe('a file');
    const none = new LrexMachine({ hostFs: 'none' });
    expect(none.line('echo a | echo b')).toBe(`echo a | echo b\nlrex: pipe: I/O error\n${PROMPT}`);
    expect(none.line('echo c')).toBe(`echo c\nc\n${PROMPT}`);
  });

  it('段のアプリは、使用中の一時ファイルを書くために開けず、消せない。FD 0・1 を閉じた後も同じで、中身も名前も残る（SC-29）', () => {
    const fs = pipes();
    const machine = boot(fs);
    // FD 0・1 を閉じる前。x で .pipe0 を .pipe1 に写した後、.pipe1 を空にしようとしても、次の段は前の段の出力を読む
    expect(
      runWithStatus(machine, 'hello | fileop x t /tmp/.pipe0 u /tmp/.pipe0 t /tmp/.pipe1 u /tmp/.pipe1 r /tmp/.pipe1 | cat').output,
    ).toBe(
      [
        't /tmp/.pipe0: Resource busy',
        'u /tmp/.pipe0: Resource busy',
        't /tmp/.pipe1: Resource busy',
        'u /tmp/.pipe1: Resource busy',
        'r /tmp/.pipe1: Resource busy', // 書き手がいる（要件 FS-09）
        GREETING,
        PROMPT,
      ].join('\n'),
    );
    // FD 0・1 を閉じた後。書き方を変えても同じ。読むだけの open は、書き手がいなくなれば通る（空いた FD 0 に入る）
    expect(runWithStatus(machine, 'hello | fileop c 0 c 1 w /tmp//.pipe0 a /tmp/./.pipe1 u /tmp/.pipe1 r /tmp/.pipe1 | cat').output).toBe(
      [
        'c 0: 0',
        'c 1: 0',
        'w /tmp//.pipe0: Resource busy',
        'a /tmp/./.pipe1: Resource busy',
        'u /tmp/.pipe1: Resource busy',
        'r /tmp/.pipe1: 0',
        PROMPT,
      ].join('\n'),
    );
    // 入力の .pipe0: FD 0 が読んでいる間も、読むだけの open は通る（要件 FS-09。読み手は何人でもよい）
    expect(runWithStatus(machine, 'echo copied | fileop r /tmp/.pipe0 | cat').output).toBe(['r /tmp/.pipe0: 3', PROMPT].join('\n'));
    // FD 0 を閉じた後（HostFS で開いている者はいない）も、書く open と消すことは SC-29 が断る。読むだけの open は通る
    expect(runWithStatus(machine, 'echo copied | fileop c 0 c 1 t /tmp/.pipe0 u /tmp/.pipe0 r /tmp/.pipe0 | cat').output).toBe(
      ['c 0: 0', 'c 1: 0', 't /tmp/.pipe0: Resource busy', 'u /tmp/.pipe0: Resource busy', 'r /tmp/.pipe0: 0', PROMPT].join('\n'),
    );
    // 相対パス
    expect(machine.line('cd /tmp')).toBe('cd /tmp\nlrex:/tmp$ ');
    expect(runWithStatus(machine, 'hello | fileop c 1 n .pipe1 u ./.pipe0 n ../tmp/.pipe0 | cat').output).toBe(
      ['c 1: 0', 'n .pipe1: Resource busy', 'u ./.pipe0: Resource busy', 'n ../tmp/.pipe0: Resource busy', 'lrex:/tmp$ '].join('\n'),
    );
    expect(machine.line('cd /')).toBe(`cd /\n${PROMPT}`);
    expect(tmpNames(fs)).toEqual([]);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('消すのを試した後・行の終わりの後・使っていない名前は守らない（アプリが作って消せる）', () => {
    const fs = pipes();
    const machine = boot(fs);
    // 3 段目: .pipe0 はシェルが消した後。読んでいる .pipe1 は守る。使っていない .pipe5 は守らない
    expect(runWithStatus(machine, 'hello | cat | fileop n /tmp/.pipe0 c 3 u /tmp/.pipe0 n /tmp/.pipe1 n /tmp/.pipe5').output).toBe(
      [
        'n /tmp/.pipe0: 3',
        'c 3: 0',
        'u /tmp/.pipe0: 0',
        'n /tmp/.pipe1: Resource busy',
        'n /tmp/.pipe5: 3',
        PROMPT,
      ].join('\n'),
    );
    expect(tmpNames(fs)).toEqual(['.pipe5']);
    // 行の終わりの後
    expect(runWithStatus(machine, 'fileop n /tmp/.pipe1 c 3 u /tmp/.pipe1 u /tmp/.pipe5').output).toBe(
      ['n /tmp/.pipe1: 3', 'c 3: 0', 'u /tmp/.pipe1: 0', 'u /tmp/.pipe5: 0', PROMPT].join('\n'),
    );
    expect(tmpNames(fs)).toEqual([]);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('前の段が FD 2〜7 をファイルで埋めると、HostFS のハンドルは 9 個。終わった後に、同じ出力のファイルを開ける', () => {
    const fs = pipes();
    const machine = boot(fs);
    const { hooks, stages } = watch(machine, fs);
    // 行は 127 文字まで: /home で、相対パスで書く
    expect(machine.line('cd /home')).toBe('cd /home\nlrex:/home$ ');
    const opens = Array.from({ length: 6 }, () => 'r readme.txt').join(' ');
    expect(runWithStatus(machine, `< readme.txt fileop c 2 ${opens} | cat > out`, hooks).output).toBe('lrex:/home$ ');
    // FD 0（入力）・FD 1（.pipe0）・FD 2〜7（readme.txt）と、保留の out。cat は終わる前に FD 1（out）を閉じる
    expect(stages).toEqual(['.pipe0/9', '.pipe0/1']);
    expect(text(fs, '/home/out')).toBe('');
    expect(runWithStatus(machine, 'echo again > out').output).toBe('lrex:/home$ ');
    expect(text(fs, '/home/out')).toBe('again\n');
    expect(tmpNames(fs)).toEqual([]);
    expect(machine.fs?.handles()).toEqual([]);
  });

  describe('Ctrl-C（^C は 1 回だけで、後の段は実行しない。後始末の後に届いた受信は残る）', () => {
    it('段のアプリの tty の入力待ち', () => {
      const fs = pipes();
      const machine = boot(fs);
      expect(send(machine, 'cat | hello\r').output).toBe('cat | hello\n');
      expect(send(machine, 'abc\r').output).toBe('abc\n');
      expect(machine.sendBreak()).toBe(`^C\n${PROMPT}`);
      expect(machine.line('pwd')).toBe(`pwd\n/\n${PROMPT}`);
      expect(tmpNames(fs)).toEqual([]);
      expect(machine.fs?.handles()).toEqual([]);
    });

    it('段のアプリのシステムコールの入口', () => {
      const fs = pipes();
      const machine = boot(fs);
      const hooks = breakAt(machine, hello.symbol('_lrx_syscall'));
      expect(runWithStatus(machine, 'hello | hello', hooks)).toEqual({ output: `^C\n${PROMPT}`, status: EINTR });
      expect(machine.line('pwd')).toBe(`pwd\n/\n${PROMPT}`);
      expect(tmpNames(fs)).toEqual([]);
      expect(machine.fs?.handles()).toEqual([]);
    });

    it('main から戻った直後と後始末の入口（段と段の間）と、組み込みコマンドの段の最中', () => {
      const fs = pipes();
      const machine = boot(fs);
      const cleanup = machine.symbol('_command_cleanup');
      // main の RET は OS へ直接戻る（crt0 は exit を呼ばない。abi-z80.md の AB-04）: システムコールを通らない。
      // Break は、RET の後の OS の戻り先（main_returned）で送る。RET の直前に立てる場合は、ホストのテスト
      // （test_shell。アプリの代わりの関数が戻る前に立てる）が確かめる
      expect(runWithStatus(machine, 'hello | hello', breakAt(machine, machine.symbol('main_returned')))).toEqual({
        output: `^C\n${PROMPT}`,
        status: 0,
      });
      expect(runWithStatus(machine, 'hello | hello', breakAt(machine, cleanup))).toEqual({ output: `^C\n${PROMPT}`, status: 0 });
      expect(runWithStatus(machine, 'echo a | hello', breakAt(machine, machine.symbol('_builtin_run')))).toEqual({
        output: `^C\n${PROMPT}`,
        status: undefined,
      });
      expect(runWithStatus(machine, 'echo a | echo b | hello > /home/out', breakAt(machine, cleanup, 2))).toEqual({
        output: `^C\n${PROMPT}`,
        status: undefined,
      });
      expect(text(fs, '/home/out')).toBe(''); // 出力のファイルは最初の段の前に開いた。保留のまま閉じる
      expect(machine.line('pwd')).toBe(`pwd\n/\n${PROMPT}`);
      expect(tmpNames(fs)).toEqual([]);
      expect(machine.fs?.handles()).toEqual([]);
    });

    it('行を決めてから最初の段までに届いた Break は、最初の段を止めない（確かめるのは段と段の間）', () => {
      const fs = pipes();
      const machine = boot(fs);
      const hooks = breakAt(machine, machine.symbol('_k_fd_save'));
      expect(runWithStatus(machine, 'echo a', hooks)).toEqual({ output: `a\n${PROMPT}^C\n${PROMPT}`, status: undefined });
      expect(machine.line('pwd')).toBe(`pwd\n/\n${PROMPT}`);
    });

    it('最後の段の後に残った Break は、次の行の入力が扱う', () => {
      const fs = pipes();
      const machine = boot(fs);
      const hooks = breakAt(machine, machine.symbol('_command_cleanup'), 2);
      expect(runWithStatus(machine, 'hello | hello', hooks)).toEqual({ output: `${GREETING}\n${PROMPT}^C\n${PROMPT}`, status: 0 });
      expect(machine.line('pwd')).toBe(`pwd\n/\n${PROMPT}`);
      expect(tmpNames(fs)).toEqual([]);
    });
  });

  /**
   * 1 段目の cat の、FD 1 への write の求めた長さと戻り値を集める（_write の入口と、_lrx_write_all の中の戻り先）。
   * 2 段目のアプリは同じ番地に置かれるので、集めるのは最初の _command_cleanup（1 段目の後始末）まで。
   * 1 段目の後の /tmp/.pipe0 の大きさも記録する。
   */
  function recordCatWrites(machine: LrexMachine, fs: HostFs) {
    const writes: { length: number; result?: number }[] = [];
    const sizes: number[] = [];
    let first = true;
    let pending = false;
    const hooks = new Map([
      [
        cat.symbol('_write'),
        () => {
          const state = machine.board.cpu.getState();
          const [low = 0, high = 0] = machine.peek((state.SP + 2) & 0xffff, 2); // 3 つ目の引数（戻り先の上）
          pending = first && ((state.H << 8) | state.L) === 1;
          if (pending) {
            writes.push({ length: low | (high << 8) });
          }
        },
      ],
      [
        callReturn(cat, '_lrx_write_all', '_write'),
        () => {
          const state = machine.board.cpu.getState();
          const last = writes[writes.length - 1];
          if (pending && last !== undefined) {
            last.result = ((((state.D << 8) | state.E) ^ 0x8000) - 0x8000);
          }
          pending = false;
        },
      ],
      [
        machine.symbol('_command_cleanup'),
        () => {
          first = false;
          const entry = fs.stat('/tmp/.pipe0');
          sizes.push(entry.ok ? entry.value.size : -1);
        },
      ],
    ]);
    return { hooks, writes, sizes };
  }

  it.each([
    ['上限をまたぐ', HOST_FS_MAX_FILE_BYTES - 100, [412, 412, 200, 100, 100, ENOSPC], 2048 + 2],
    ['上限にちょうど達する', HOST_FS_MAX_FILE_BYTES, [512, 512, 512, 512, 200, ENOSPC], 2048 + 1],
  ])('前の段の書き込みが 1 MiB の%s: 書けた分だけを返し（一時ファイルに残る）、続けて書くと ENOSPC。次の段は動く', (_, size, tail, count) => {
    const fs = pipes({ '/home/big': new Uint8Array(size), '/home/small': new Uint8Array(200) });
    const machine = boot(fs);
    const { hooks, writes, sizes } = recordCatWrites(machine, fs);
    expect(runWithStatus(machine, 'cat /home/big /home/small | hello', hooks)).toEqual({
      output: `cat: No space left on device\n${GREETING}\n${PROMPT}`,
      status: 0,
    });
    // 最後の 3 回（求めた長さ → 戻り値）。それより前は、求めた長さがすべて書けた
    expect(writes.slice(-3).flatMap(({ length, result }) => [length, result])).toEqual(tail);
    expect(writes.slice(0, -3).every(({ length, result }) => length === 512 && result === 512)).toBe(true);
    expect(writes.length).toBe(count);
    expect(sizes).toEqual([HOST_FS_MAX_FILE_BYTES, HOST_FS_MAX_FILE_BYTES]);
    expect(tmpNames(fs)).toEqual([]);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('前の段の書き込みが FS の空きをまたぐ: 書けた分だけを返し、続けて書くと ENOSPC。次の段は動き、一時ファイルは消える', () => {
    const fs = pipes({ '/home/small': new Uint8Array(200) });
    fillFs(fs, 300);
    const machine = boot(fs);
    const { hooks, writes, sizes } = recordCatWrites(machine, fs);
    expect(runWithStatus(machine, 'cat /home/small /home/small | hello', hooks)).toEqual({
      output: `cat: No space left on device\n${GREETING}\n${PROMPT}`,
      status: 0,
    });
    expect(writes).toEqual([
      { length: 200, result: 200 },
      { length: 200, result: 100 },
      { length: 100, result: ENOSPC },
    ]);
    expect(sizes).toEqual([300, 300]);
    expect(tmpNames(fs)).toEqual([]);
    expect(machine.fs?.handles()).toEqual([]);
  });
});

describe('Phase 4 Step 3 のコマンド（要件 8.2、CMD-03、FS-06、FS-09、DEV-02、DEV-03、TST-02 の 3・7・9・11）', () => {
  const cp = cApp('bin', 'cp');
  const rm = cApp('bin', 'rm');
  const mkdir = cApp('bin', 'mkdir');
  const uname = cApp('bin', 'uname');

  /** /bin に 7 本のコマンドを置き、/tmp と files を持つ HostFS（/home/readme.txt は "hi\n"）。 */
  function seven(files: Readonly<Record<string, ArrayLike<number>>> = {}): HostFs {
    return fsWithPrograms(
      {
        '/bin/hello': hello.lrx,
        '/bin/ls': ls.lrx,
        '/bin/cat': cat.lrx,
        '/bin/cp': cp.lrx,
        '/bin/rm': rm.lrx,
        '/bin/mkdir': mkdir.lrx,
        '/bin/uname': uname.lrx,
        ...files,
      },
      ['/tmp'],
    );
  }

  function exists(fs: HostFs, path: string): boolean {
    return fs.stat(path).ok;
  }

  const text = (fs: HostFs, path: string) => new TextDecoder().decode(readFile(fs, path));
  const led = (machine: LrexMachine) => machine.board.leds.getState().value;

  describe('ls -1 とファイルの指定（SC-32。docs/syscall.md の 10 章）', () => {
    it('1 行に 1 つずつ、-1 の無い形と同じ名前を同じ順に出す。空のディレクトリでは何も出さない', () => {
      const machine = boot(seven());
      const plain = runWithStatus(machine, 'ls /');
      expect(plain).toEqual({ output: `bin  dev  home  tmp\n${PROMPT}`, status: 0 });
      expect(runWithStatus(machine, 'ls -1 /')).toEqual({ output: `bin\ndev\nhome\ntmp\n${PROMPT}`, status: 0 });
      expect(runWithStatus(machine, 'ls -1')).toEqual({ output: `bin\ndev\nhome\ntmp\n${PROMPT}`, status: 0 });
      expect(runWithStatus(machine, 'ls -1 /bin')).toEqual({
        output: `cat\ncp\nhello\nls\nmkdir\nrm\nuname\n${PROMPT}`,
        status: 0,
      });
      expect(runWithStatus(machine, 'ls -1 /dev')).toEqual({ output: `dip\nled\nnull\ntty\n${PROMPT}`, status: 0 });
      expect(runWithStatus(machine, 'ls -1 /tmp')).toEqual({ output: PROMPT, status: 0 });
      expect(machine.fs?.handles()).toEqual([]);
    });

    it('ファイルとデバイスは、打たれたままの文字列を出す（-1 の有無によらない。デバイスを開かない）', () => {
      const machine = boot(seven());
      expect(machine.line('cd /home')).toBe('cd /home\nlrex:/home$ ');
      for (const path of ['/home/readme.txt', 'readme.txt', './readme.txt', '../home/./readme.txt', '/dev/led', '/dev/led/']) {
        for (const option of ['', '-1 ']) {
          expect(runWithStatus(machine, `ls ${option}${path}`)).toEqual({ output: `${path}\nlrex:/home$ `, status: 0 });
        }
      }
    });

    it('readdir の途中のエラーでは、LF を補わない（名前の行は LF で終わっている）。出力のエラーは、その場で止まる', () => {
      const machine = boot(seven());
      const third = failAt(machine, ls, '_readdir', 3, EIO);
      expect(runWithStatus(machine, 'ls -1 /', third.hooks)).toEqual({ output: `bin\ndev\nls: I/O error\n${PROMPT}`, status: 1 });
      const newline = failAt(machine, ls, '_lrx_write_all', 2, EIO); // "bin" の後の LF
      expect(runWithStatus(machine, 'ls -1 /', newline.hooks)).toEqual({ output: `binls: I/O error\n${PROMPT}`, status: 1 });
      expect(newline.seen.count).toBe(2 + 4); // 2 回目で止まり、後の 4 回は lrx_perror が FD 2 に書いた分
    });
  });

  describe('cp（SC-19、SC-24。docs/syscall.md の 8 章「cp のエラー」）', () => {
    it('通常のファイルを写す（先を作るか、空にして書く）。バイナリと 512 バイトを超える大きさ。何も出さず 0 で終わる', () => {
      const data = Uint8Array.from({ length: 1300 }, (_, index) => (index * 7) & 0xff);
      const fs = seven({ '/home/data': data, '/home/long': new Uint8Array(4000).fill(0x41) });
      const machine = boot(fs);
      expect(runWithStatus(machine, 'cp /home/data /home/copy')).toEqual({ output: PROMPT, status: 0 });
      expect(readFile(fs, '/home/copy')).toEqual(data);
      expect(runWithStatus(machine, 'cp /home/readme.txt /home/long')).toEqual({ output: PROMPT, status: 0 });
      expect(text(fs, '/home/long')).toBe('hi\n');
      expect(machine.line('cd /home')).toBe('cd /home\nlrex:/home$ ');
      expect(runWithStatus(machine, 'cp ../home/data ./x')).toEqual({ output: 'lrex:/home$ ', status: 0 });
      expect(readFile(fs, '/home/x')).toEqual(data);
      expect(runWithStatus(machine, 'cp readme.txt /dev/null')).toEqual({ output: 'lrex:/home$ ', status: 0 });
      expect(runWithStatus(machine, 'cp readme.txt /dev/tty')).toEqual({ output: 'hi\nlrex:/home$ ', status: 0 });
      expect(machine.fs?.handles()).toEqual([]);
    });

    it('引数の数の誤りは、何も調べずに EINVAL。元と先の誤り（ディレクトリ・デバイス・無い）は、その文で 1 で終わる', () => {
      const fs = seven({ '/home/a': [0x61] });
      const machine = boot(fs);
      const stats = failAt(machine, cp, '_stat', 0, 0);
      const einval = { output: `cp: Invalid argument\n${PROMPT}`, status: 1 };
      for (const line of ['cp', 'cp /home/a', 'cp /home/a /home/b /home/c']) {
        expect(runWithStatus(machine, line, stats.hooks), line).toEqual(einval);
      }
      expect(stats.seen.count).toBe(0);
      const cases: readonly (readonly [string, string])[] = [
        ['cp /home/missing /home/b', 'No such file or directory'],
        ['cp /home /home/b', 'Is a directory'],
        ['cp /dev/dip /home/b', 'Invalid argument'],
        ['cp /dev /home/b', 'Is a directory'],
        ['cp /home/a /home', 'Is a directory'],
        ['cp /home/a /dev', 'Is a directory'],
        ['cp /home/a /home/a/x', 'Not a directory'],
        ['cp /home/a /nosuch/b', 'No such file or directory'],
        ['cp /home/a /dev/dip', 'Invalid argument'],
        ['cp /home/a /dev/nosuch', 'Invalid argument'],
      ];
      for (const [line, message] of cases) {
        expect(runWithStatus(machine, line), line).toEqual({ output: `cp: ${message}\n${PROMPT}`, status: 1 });
      }
      expect(exists(fs, '/home/b')).toBe(false);
      expect(text(fs, '/home/a')).toBe('a');
      // 誤りの順（ERR-05）: 先のディレクトリは、元の open（シェルが書くために開いていて EBUSY）より先に見つかる
      expect(runWithStatus(machine, 'cp /home/a /home >> /home/a')).toEqual({ output: `cp: Is a directory\n${PROMPT}`, status: 1 });
      expect(runWithStatus(machine, 'cp /home/a /home/b >> /home/a')).toEqual({ output: `cp: Resource busy\n${PROMPT}`, status: 1 });
      expect(text(fs, '/home/a')).toBe('a');
      expect(machine.fs?.handles()).toEqual([]);
    });

    it('元と先が同じファイルなら EBUSY で、内容が残る。先が開かれていても EBUSY（SC-19）', () => {
      const fs = seven({ '/home/a': Array.from(bytes('apple\n')), '/home/b': Array.from(bytes('banana\n')) });
      const machine = boot(fs);
      const busy = (cwd: string) => ({ output: `cp: Resource busy\n${cwd}`, status: 1 });
      expect(machine.line('cd /home')).toBe('cd /home\nlrex:/home$ ');
      const home = 'lrex:/home$ ';
      expect(runWithStatus(machine, 'cp a a')).toEqual(busy(home));
      expect(runWithStatus(machine, 'cp a ./a')).toEqual(busy(home));
      expect(runWithStatus(machine, 'cp /home/a a')).toEqual(busy(home));
      expect(text(fs, '/home/a')).toBe('apple\n');
      expect(runWithStatus(machine, 'cp a b < b')).toEqual(busy(home));
      expect(runWithStatus(machine, 'cp a b >> b')).toEqual(busy(home));
      expect(text(fs, '/home/a')).toBe('apple\n');
      expect(text(fs, '/home/b')).toBe('banana\n');
      // > b は、cp が始まる前にシェルが b を空にする。cp は EBUSY で、b は空のまま残る（SC-19 の注）
      expect(runWithStatus(machine, 'cp a b > b')).toEqual(busy(home));
      expect(text(fs, '/home/a')).toBe('apple\n');
      expect(text(fs, '/home/b')).toBe('');
      // 先が無ければ、シェルが作った空の先が残る
      expect(runWithStatus(machine, 'cp a c >> c')).toEqual(busy(home));
      expect(text(fs, '/home/c')).toBe('');
      // 別の既存のファイルへは写せる
      expect(runWithStatus(machine, 'cp a b')).toEqual({ output: home, status: 0 });
      expect(text(fs, '/home/b')).toBe('apple\n');
      expect(machine.fs?.handles()).toEqual([]);
    });

    it.each([
      ['どちらも閉じられる', 0, '', 0, [4, 3]],
      ['先の close が失敗: 元は閉じずに終わる', 1, 'cp: I/O error\n', 1, [4]],
      ['元の close が失敗', 2, 'cp: I/O error\n', 1, [4, 3]],
    ])('写し終えたら、先（FD 4）、元（FD 3）の順に close する。%s（docs/syscall.md の 8 章「cat・cp の写し方」）', (_, fail, error, status, closed) => {
      const fs = seven({ '/home/a': Array.from(bytes('apple\n')) });
      const machine = boot(fs);
      const fds: number[] = [];
      const hooks = new Map([
        [
          cp.symbol('_close'),
          () => {
            const state = machine.board.cpu.getState();
            fds.push((state.H << 8) | state.L);
            if (fds.length === fail) {
              returnNow(machine, '_close', EIO);
            }
          },
        ],
      ]);
      expect(runWithStatus(machine, 'cp /home/a /home/b', hooks)).toEqual({ output: `${error}${PROMPT}`, status });
      expect(fds).toEqual(closed);
      expect(text(fs, '/home/b')).toBe('apple\n'); // 書いた分は残る
      expect(machine.fs?.handles()).toEqual([]); // 閉じなかった FD は、OS の後始末が閉じる
    });

    it('写す途中で元の read が失敗したら、その文を出して 1 で終わる。先には、それまでに書いた分が残る', () => {
      const data = Uint8Array.from({ length: 700 }, (_, index) => (index * 5) & 0xff);
      const fs = seven({ '/home/a': data });
      const machine = boot(fs);
      const reads = failAt(machine, cp, '_read', 2, EIO);
      expect(runWithStatus(machine, 'cp /home/a /home/b', reads.hooks)).toEqual({ output: `cp: I/O error\n${PROMPT}`, status: 1 });
      expect(readFile(fs, '/home/b')).toEqual(data.slice(0, 512));
      expect(readFile(fs, '/home/a')).toEqual(data);
      expect(machine.fs?.handles()).toEqual([]);
    });

    it('Ctrl-C で終えても、先の名前は無くならない（先の open の前なら元のまま、直後なら空、一部を書いた後なら書けた分）', () => {
      const data = Uint8Array.from({ length: 1000 }, (_, index) => index & 0xff);
      // cp のシステムコール: 1 stat 元、2 stat 先、3 open 元、4 open 先、5 read、6 write、7 read ...
      const cases: readonly (readonly [number, Uint8Array])[] = [
        [4, bytes('old\n')],
        [5, new Uint8Array(0)],
        [7, data.slice(0, 512)],
      ];
      for (const [n, expected] of cases) {
        const fs = seven({ '/home/a': data, '/home/b': Array.from(bytes('old\n')) });
        const machine = boot(fs);
        const hooks = breakAt(machine, cp.symbol('_lrx_syscall'), n);
        expect(runWithStatus(machine, 'cp /home/a /home/b', hooks), `n ${n}`).toEqual({ output: `^C\n${PROMPT}`, status: EINTR });
        expect(readFile(fs, '/home/b'), `n ${n}`).toEqual(expected);
        expect(machine.fs?.handles()).toEqual([]);
      }
    });

    it.each([255, 256, 257])('空きが %i バイトのとき、512 バイトのファイルは書けた分を残して、ENOSPC で 1 で終わる（TST-02 の 3）', (free) => {
      const data = Uint8Array.from({ length: 512 }, (_, index) => (index * 3) & 0xff);
      const fs = seven({ '/home/data': data });
      fillFs(fs, free);
      const others = fileDigests(fs);
      const machine = boot(fs);
      const writes = recordHl(machine, cp, '_write');
      expect(runWithStatus(machine, 'cp /home/data /home/out', writes.hooks)).toEqual({
        output: `cp: No space left on device\n${PROMPT}`,
        status: 1,
      });
      expect(readFile(fs, '/home/out')).toEqual(data.slice(0, free));
      expect(fileDigests(fs, ['/home/out'])).toEqual(others); // 元のファイルも、ほかのファイルも、変わらない
      // 先（FD 4）への短い write の後に、残りを書いて ENOSPC。FD 2 は lrx_perror の文
      expect(writes.values.filter((fd) => fd !== 2)).toEqual([4, 4]);
      expect(machine.fs?.handles()).toEqual([]);
    });
  });

  describe('/dev/led と /dev/dip をコマンドで使う（docs/syscall.md の 4.3・4.4、10 章「出力の close のエラー」「出力のエラーの文」）', () => {
    it('リダイレクトとパイプで LED に出し、DIP を読む', () => {
      const fs = seven();
      const machine = boot(fs);
      expect(runWithStatus(machine, 'echo 7 > /dev/led')).toEqual({ output: PROMPT, status: undefined });
      expect(led(machine)).toBe(7);
      expect(runWithStatus(machine, 'echo 300 > /dev/led')).toEqual({ output: `echo: Invalid argument\n${PROMPT}`, status: undefined });
      expect(runWithStatus(machine, 'echo 12 >> /dev/led')).toEqual({ output: PROMPT, status: undefined });
      expect(led(machine)).toBe(12);
      expect(runWithStatus(machine, 'echo 33 | cat | cat > /dev/led').output).toBe(PROMPT);
      expect(led(machine)).toBe(33);
      machine.board.dip.setValue(165);
      expect(runWithStatus(machine, 'cat /dev/dip')).toEqual({ output: `165\n${PROMPT}`, status: 0 });
      expect(runWithStatus(machine, 'cat < /dev/dip | cat > /dev/led').output).toBe(PROMPT);
      expect(led(machine)).toBe(165);
      expect(runWithStatus(machine, 'cat /dev/led')).toEqual({ output: `cat: Invalid argument\n${PROMPT}`, status: 1 });
      expect(runWithStatus(machine, 'cp /dev/dip /home/x')).toEqual({ output: `cp: Invalid argument\n${PROMPT}`, status: 1 });
      expect(machine.fs?.handles()).toEqual([]);
    });

    it('出力のエラーの文: hello・ls・uname を /dev/led に向けると、"<名前>: Invalid argument" で 1 で終わる', () => {
      const machine = boot(seven());
      for (const name of ['hello', 'ls /', 'uname']) {
        const command = name.split(' ')[0] ?? '';
        expect(runWithStatus(machine, `${name} > /dev/led`), name).toEqual({ output: `${command}: Invalid argument\n${PROMPT}`, status: 1 });
      }
      expect(led(machine)).toBe(0);
    });

    it('出力のエラーの文: 容量を使い切った FS の、大きさ 0 のファイルへの出力は、コマンドの write の ENOSPC で 1 で終わる', () => {
      const fs = seven({ '/home/f': [] });
      fillFs(fs);
      const machine = boot(fs);
      for (const [line, app] of [['hello > /home/f', hello], ['ls / > /home/f', ls], ['uname > /home/f', uname]] as const) {
        const writes = recordHl(machine, app, '_write');
        const command = line.split(' ')[0] ?? '';
        // status 1 は、リダイレクトの open が通り、コマンドが動いて、自分で終わったこと
        expect(runWithStatus(machine, line, writes.hooks), line).toEqual({
          output: `${command}: No space left on device\n${PROMPT}`,
          status: 1,
        });
        expect(writes.values.filter((fd) => fd !== 2)).toEqual([1]); // FD 1 への write が ENOSPC を返した（FD 2 は文）
        expect(readFile(fs, '/home/f').length).toBe(0);
      }
    });

    it('出力の close のエラー: LF の無い最後の行の誤りを、cat f > /dev/led と cp f /dev/led が同じに返す', () => {
      const cases: readonly (readonly [string, number])[] = [
        ['255', 0],
        ['256', 1],
        ['x', 1],
        ['256\n', 1],
        ['x\n7\n', 1],
      ];
      for (const [content, status] of cases) {
        const fs = seven({ '/home/f': Array.from(bytes(content)) });
        const machine = boot(fs);
        for (const line of ['cat /home/f > /dev/led', 'cp /home/f /dev/led']) {
          expect(runWithStatus(machine, 'echo 9 > /dev/led').output).toBe(PROMPT);
          const command = line.split(' ')[0] ?? '';
          const output = status === 0 ? PROMPT : `${command}: Invalid argument\n${PROMPT}`;
          expect(runWithStatus(machine, line), `${JSON.stringify(content)} ${line}`).toEqual({ output, status });
          expect(led(machine), `${JSON.stringify(content)} ${line}`).toBe(status === 0 ? 255 : 9);
        }
        expect(machine.fs?.handles()).toEqual([]);
      }
    });
  });

  describe('rm・mkdir・uname（SC-08、SC-24、SC-33）', () => {
    it('rm は引数を順に消し、失敗しても残りを続けて、1 で終わる。成功は何も出さず 0', () => {
      const fs = seven({ '/home/a': [1], '/home/b': [2], '/home/c': [3] });
      const machine = boot(fs);
      expect(runWithStatus(machine, 'rm /home/a /home/missing /home/b')).toEqual({
        output: `rm: No such file or directory\n${PROMPT}`,
        status: 1,
      });
      expect(exists(fs, '/home/a')).toBe(false);
      expect(exists(fs, '/home/b')).toBe(false);
      expect(runWithStatus(machine, 'rm')).toEqual({ output: `rm: Invalid argument\n${PROMPT}`, status: 1 });
      expect(runWithStatus(machine, 'rm /home /dev/led /dev /home/c')).toEqual({
        output: `rm: Is a directory\nrm: Invalid argument\nrm: Is a directory\n${PROMPT}`,
        status: 1,
      });
      expect(exists(fs, '/home/c')).toBe(false);
      // 開いているファイルは消せない（FS-09）
      expect(runWithStatus(machine, 'rm /home/readme.txt < /home/readme.txt')).toEqual({ output: `rm: Resource busy\n${PROMPT}`, status: 1 });
      expect(exists(fs, '/home/readme.txt')).toBe(true);
      expect(runWithStatus(machine, 'rm -f')).toEqual({ output: `rm: No such file or directory\n${PROMPT}`, status: 1 });
      expect(runWithStatus(machine, 'rm /home/readme.txt')).toEqual({ output: PROMPT, status: 0 });
      expect(fs.list('/home')).toEqual({ ok: true, value: [] });
      expect(machine.fs?.handles()).toEqual([]);
    });

    it('mkdir は引数の順に作り、失敗しても残りを続けて、1 で終わる', () => {
      const fs = seven();
      const machine = boot(fs);
      expect(runWithStatus(machine, 'mkdir /home/w /home/w/x')).toEqual({ output: PROMPT, status: 0 });
      expect(fs.list('/home/w/x')).toEqual({ ok: true, value: [] });
      expect(runWithStatus(machine, 'mkdir /home/w /nosuch/y /dev/led /dev/z /home/z')).toEqual({
        output: `mkdir: File exists\nmkdir: No such file or directory\nmkdir: File exists\nmkdir: Invalid argument\n${PROMPT}`,
        status: 1,
      });
      expect(exists(fs, '/home/z')).toBe(true);
      expect(runWithStatus(machine, 'mkdir')).toEqual({ output: `mkdir: Invalid argument\n${PROMPT}`, status: 1 });
      expect(machine.line('cd /home/w')).toBe('cd /home/w\nlrex:/home/w$ ');
      expect(runWithStatus(machine, 'mkdir ../v .')).toEqual({ output: 'mkdir: File exists\nlrex:/home/w$ ', status: 1 });
      expect(exists(fs, '/home/v')).toBe(true);
    });

    it('uname は "LrexOS <版> z80" を出す。引数は無視する', () => {
      const machine = boot(seven());
      expect(runWithStatus(machine, 'uname')).toEqual({ output: `LrexOS ${VERSION} z80\n${PROMPT}`, status: 0 });
      expect(runWithStatus(machine, 'uname -a x')).toEqual({ output: `LrexOS ${VERSION} z80\n${PROMPT}`, status: 0 });
      expect(runWithStatus(machine, 'uname | cat')).toEqual({ output: `LrexOS ${VERSION} z80\n${PROMPT}`, status: 0 });
    });
  });

  describe('消せなかった一時ファイルを、reboot の後に rm で消す（TST-02 の 11。docs/architecture.md の AD-23）', () => {
    /**
     * OS の bios_fs_close の入口で、/tmp/.pipe0 の、write（書く）か read（読む）のハンドルを閉じるのを、呼ばずに
     * -EIO を返したことにする（HostFS にハンドルが残る。docs/syscall.md の SC-17）。
     */
    function failClose(machine: LrexMachine, fs: HostFs, writer: boolean) {
      const seen = { count: 0 };
      const hooks = new Map([
        [
          machine.symbol('_bios_fs_close'),
          () => {
            const handle = machine.board.cpu.getState().A;
            const state = fs.handles().find((entry) => entry.handle === handle);
            if (
              seen.count === 0 &&
              state?.kind === 'file' &&
              state.path === '/tmp/.pipe0' &&
              ((state.mode & O.WRITE) !== 0) === writer
            ) {
              seen.count++;
              returnNow(machine, '_bios_fs_close', EIO);
            }
          },
        ],
      ]);
      return { hooks, seen };
    }

    it('読み終えた一時ファイル: 消せない文が 1 回出て、残りの段は動く。reboot の後に rm で消せる', () => {
      const fs = seven();
      const machine = boot(fs);
      const fail = failClose(machine, fs, false);
      expect(runWithStatus(machine, 'echo a | cat | cat', fail.hooks).output).toBe(`lrex: pipe: Resource busy\na\n${PROMPT}`);
      expect(fail.seen.count).toBe(1);
      expect(fs.list('/tmp')).toEqual({ ok: true, value: [{ name: '.pipe0', kind: 'file', size: 2 }] });
      expect(fs.handles().length).toBe(1);
      // 起動し直す前は、残ったハンドルが消すのを止める（シェルはもう守っていない）
      expect(runWithStatus(machine, 'rm /tmp/.pipe0')).toEqual({ output: `rm: Resource busy\n${PROMPT}`, status: 1 });
      expect(runWithStatus(machine, 'reboot').output).toBe(banner('HostFS (protocol 1)'));
      expect(fs.handles()).toEqual([]);
      expect(runWithStatus(machine, 'rm /tmp/.pipe0')).toEqual({ output: PROMPT, status: 0 });
      expect(fs.list('/tmp')).toEqual({ ok: true, value: [] });
    });

    it('書き終えた一時ファイル: 次の段は開けず（EBUSY）、消せない文と合わせて 2 回出る。reboot の後に rm で消せる', () => {
      const fs = seven();
      const machine = boot(fs);
      const fail = failClose(machine, fs, true);
      expect(runWithStatus(machine, 'echo a | cat', fail.hooks).output).toBe(
        `lrex: pipe: Resource busy\nlrex: pipe: Resource busy\n${PROMPT}`,
      );
      expect(fail.seen.count).toBe(1);
      expect(fs.list('/tmp')).toEqual({ ok: true, value: [{ name: '.pipe0', kind: 'file', size: 2 }] });
      expect(runWithStatus(machine, 'reboot').output).toBe(banner('HostFS (protocol 1)'));
      expect(runWithStatus(machine, 'rm /tmp/.pipe0')).toEqual({ output: PROMPT, status: 0 });
      expect(fs.list('/tmp')).toEqual({ ok: true, value: [] });
      expect(fs.handles()).toEqual([]);
    });
  });
});
