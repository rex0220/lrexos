// 外部コマンド（C のアプリ）を、シェルの行で動かして確かめる（Phase 3: hello・ls・cat）。
//
// コマンドは make apps が作った build/bin/*.lrx を、HostFS の /bin に置いて使う。
// 出力のエラーは、待っている OS の FD 1 を、k_close と k_open（直接呼ぶ）で差し替えて起こす（リダイレクトは
// Phase 4。差し替えた FD は、行の前後の控えと後始末（AD-06）で、そのまま次の行にも残る。cat は終わる前に
// FD 1 を閉じるので、cat の出力をファイルに向けたボードは、その 1 行だけに使う）。
// 終了の値は、program_exit に着いた時の HL で見る（シェルは終了コードを表示しない。要件 SH-06）。
// 本物の HostFS では起こせないエラー（opendir、readdir の途中、closedir、入力の read と close、FD 1 の close、
// 1 回だけの出力のエラー）は、アプリの libc の関数の入口で止めて、呼ばずに負の値を返したことにする
// （docs/architecture.md の 6.1）。
//
// docs/syscall.md の 8 章（hello、ls、cat、SC-21、SC-24、SC-31、SC-32）、要件 8.2、SH-04、SH-05、ERR-03、CMD-03、
// FS-06、FS-07。
import { describe, expect, it } from 'vitest';
import { O } from './bios';
import { cApp } from './apps';
import { Kernel } from './kernel';
import { fsWithPrograms } from './lrx';
import { LrexMachine, PROMPT, lf } from './machine';
import { HOST_FS_MAX_FILE_BYTES, HOST_FS_MAX_TOTAL_BYTES } from '@z80-lens/hostfs';
import type { HostFs } from '@z80-lens/hostfs';

const hello = cApp('bin', 'hello');
const ls = cApp('bin', 'ls');
const cat = cApp('bin', 'cat');
const GREETING = 'Hello from a C application!';
const EIO = -5;

/** /bin に 3 本のコマンドを置き、files も置いた HostFS（/home/readme.txt は "hi\n"）。 */
function programs(files: Readonly<Record<string, ArrayLike<number>>> = {}): HostFs {
  return fsWithPrograms({ '/bin/hello': hello.lrx, '/bin/ls': ls.lrx, '/bin/cat': cat.lrx, ...files });
}

function boot(fs: HostFs = programs()): LrexMachine {
  return new LrexMachine({ hostFs: fs });
}

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** 打つ文字を送って入力待ちまで動かし、出力（改行は LF）と、program_exit に着いた時の HL（終了の値）を返す。 */
function send(
  machine: LrexMachine,
  text: string,
  hooks: ReadonlyMap<number, () => void> = new Map(),
): { output: string; status: number | undefined } {
  const programExit = machine.symbol('_program_exit');
  let status: number | undefined;
  machine.board.uart.receive(Array.from(text, (c) => c.charCodeAt(0)));
  const output = lf(
    machine.runStopping([programExit, ...hooks.keys()], (pc) => {
      if (pc === programExit) {
        const state = machine.board.cpu.getState();
        status = (((state.H << 8) | state.L) ^ 0x8000) - 0x8000;
      } else {
        hooks.get(pc)?.();
      }
    }).text,
  );
  return { output, status };
}

/** 1 行を打ち、エコーの後の出力と終了の値を返す。 */
function runWithStatus(
  machine: LrexMachine,
  text: string,
  hooks?: ReadonlyMap<number, () => void>,
): { output: string; status: number | undefined } {
  const { output, status } = send(machine, `${text}\r`, hooks);
  expect(output.startsWith(`${text}\n`)).toBe(true);
  return { output: output.slice(text.length + 1), status };
}

/** 3 つ目からの引数を、スタックに置く関数（バイト数）。abi-z80.md 2.2 の約束で、呼ばれた側が取り除く。 */
const STACK_ARGUMENTS: Readonly<Record<string, number>> = { _read: 2, _write: 2, _lrx_write_all: 2 };

/**
 * 入口で止まった関数 name を呼ばずに、value を返したことにする（DE = value。戻り先へ戻り、スタックの引数も
 * 取り除く。abi-z80.md 2.2 の __sdcccall(1)）。
 */
function returnNow(machine: LrexMachine, name: string, value: number): void {
  const state = machine.board.cpu.getState();
  const [low = 0, high = 0] = machine.peek(state.SP, 2);
  const sp = (state.SP + 2 + (STACK_ARGUMENTS[name] ?? 0)) & 0xffff;
  machine.board.cpu.setState({ PC: low | (high << 8), SP: sp, D: (value >> 8) & 0xff, E: value & 0xff });
}

/** アプリの関数 name の入口に着いた回を数え、fail の回（1 から数える。0 なら数えるだけ）に、value を返したことにする。 */
function failAt(machine: LrexMachine, app: { symbol(name: string): number }, name: string, fail: number, value: number) {
  const seen = { count: 0 };
  const hooks = new Map([
    [
      app.symbol(name),
      () => {
        seen.count++;
        if (seen.count === fail) {
          returnNow(machine, name, value);
        }
      },
    ],
  ]);
  return { hooks, seen };
}

/** アプリの関数 name を呼んだときの HL（1 番目の引数）を集める。 */
function recordHl(machine: LrexMachine, app: { symbol(name: string): number }, name: string) {
  const values: number[] = [];
  const hooks = new Map([
    [
      app.symbol(name),
      () => {
        const state = machine.board.cpu.getState();
        values.push((state.H << 8) | state.L);
      },
    ],
  ]);
  return { hooks, values };
}

/** 待っている OS の FD 1 を閉じて、path を flags で開き直す（空いている最小の番号の 1 に入る）。 */
function replaceStdout(machine: LrexMachine, path: string, flags: number): void {
  const k = new Kernel(machine);
  expect(k.close(1)).toBe(0);
  expect(k.open(path, flags)).toBe(1);
}

function readFile(fs: HostFs, path: string): Uint8Array {
  const read = fs.readFile(path);
  if (!read.ok) {
    throw new Error(`cannot read ${path}`);
  }
  return read.value;
}

/** HostFS のファイルの大きさの合計。 */
function usedBytes(fs: HostFs, path = '/'): number {
  const list = fs.list(path);
  if (!list.ok) {
    throw new Error(`cannot list ${path}`);
  }
  return list.value.reduce((sum, entry) => {
    const child = `${path === '/' ? '' : path}/${entry.name}`;
    return sum + (entry.kind === 'directory' ? usedBytes(fs, child) : entry.size);
  }, 0);
}

/** HostFS の全体の容量（4 MiB）を、空きが free バイトになるまで、1 MiB までのファイル（/home/fill0〜）で使う。 */
function fillFs(fs: HostFs, free = 0): void {
  let fill = HOST_FS_MAX_TOTAL_BYTES - usedBytes(fs) - free;
  for (let index = 0; fill > 0; index++) {
    const size = Math.min(fill, HOST_FS_MAX_FILE_BYTES);
    expect(fs.writeFile(`/home/fill${index}`, new Uint8Array(size)).ok).toBe(true);
    fill -= size;
  }
  expect(usedBytes(fs)).toBe(HOST_FS_MAX_TOTAL_BYTES - free);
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
    // Phase 3 の /dev/led は、write が ENOSYS（docs/architecture.md の 10 章。Phase 4 で EINVAL になる）
    replaceStdout(machine, '/dev/led', O.WRITE);
    expect(runWithStatus(machine, 'hello')).toEqual({ output: `hello: Function not implemented\n${PROMPT}`, status: 1 });
    expect(runWithStatus(machine, '/bin/hello a')).toEqual({ output: `hello: Function not implemented\n${PROMPT}`, status: 1 });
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

  it('無いパスは ENOENT。パスが 2 つ以上は、stat の前に EINVAL（Phase 3 は -1 もパス）。どれも 1 で終わる', () => {
    const machine = boot();
    const enoent = { output: `ls: No such file or directory\n${PROMPT}`, status: 1 };
    const einval = { output: `ls: Invalid argument\n${PROMPT}`, status: 1 };
    expect(runWithStatus(machine, 'ls /nosuch')).toEqual(enoent);
    expect(runWithStatus(machine, 'ls ""')).toEqual(enoent); // 空のパス
    expect(runWithStatus(machine, 'ls -1')).toEqual(enoent); // -1 という名前（Phase 4 でオプションになる）
    const stats = failAt(machine, ls, '_stat', 0, 0);
    expect(runWithStatus(machine, 'ls / /bin', stats.hooks)).toEqual(einval);
    expect(runWithStatus(machine, 'ls /nosuch /x', stats.hooks)).toEqual(einval);
    expect(runWithStatus(machine, 'ls -1 /', stats.hooks)).toEqual(einval);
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
    const machine = boot();
    replaceStdout(machine, '/dev/led', O.WRITE);
    const reads = failAt(machine, ls, '_readdir', 0, 0);
    expect(runWithStatus(machine, 'ls /', reads.hooks)).toEqual({ output: `ls: Function not implemented\n${PROMPT}`, status: 1 });
    expect(reads.seen.count).toBe(1);
    expect(runWithStatus(machine, 'ls /home/readme.txt')).toEqual({ output: `ls: Function not implemented\n${PROMPT}`, status: 1 });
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
    expect(runWithStatus(machine, 'cat /home/readme.txt')).toEqual({ output: `cat: Function not implemented\n${PROMPT}`, status: 1 });
  });

  it.each([255, 256, 257])('空きが %i バイトのとき、512 バイトのファイルは書けた分を残して、ENOSPC で 1 で終わる（FS-06）', (free) => {
    const data = Uint8Array.from({ length: 512 }, (_, index) => index & 0xff);
    const fs = programs({ '/home/data': data, '/home/out': [] });
    fillFs(fs, free);
    const machine = boot(fs);
    replaceStdout(machine, '/home/out', O.WRITE);
    expect(runWithStatus(machine, 'cat /home/data')).toEqual({ output: `cat: No space left on device\n${PROMPT}`, status: 1 });
    expect(readFile(fs, '/home/out')).toEqual(data.slice(0, free));
  });
});
