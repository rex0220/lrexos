// シェルの行の解析と、組み込みコマンド（help・cd・pwd・echo・reboot）と、そのリダイレクトを、Z80 で動かして確かめる。
// （docs/architecture.md の 3.2、AD-18〜AD-20、AD-26、AD-31。要件 SH-02〜SH-05、CMD-01、BOOT-03、BOOT-04、ERR-03、
// ERR-05、FS-01、FS-09）
import { describe, expect, it } from 'vitest';
import { O } from './bios';
import { Kernel, LRX_TYPE } from './kernel';
import { HOSTFS_PORTS, LrexMachine, PROMPT, VersionOnlyHostFs, banner, hostFsWith, lf } from './machine';

/** 既定のボード（lrexos モードと本物の HostFS）の起動の表示。 */
const BOOTED = banner('HostFS (protocol 1)');

const HELP = [
  'Built-in commands:',
  '  help            show this help',
  '  cd [dir]        change the current directory',
  '  pwd             print the current directory',
  '  echo [arg...]   print the arguments',
  '  reboot          restart the OS',
  'External commands (in /bin):',
  '  ls [-1] [path]   cat [file...]   cp src dst   rm file...',
  '  mkdir dir...   uname   hello [arg...]',
  '  grep text [file...]   wc [file...]   head [-n lines] [file]',
  '  hexdump [file...]',
  'Redirection and pipes:',
  '  command < file   command > file   command >> file',
  '  command | command',
  '',
].join('\n');

/** /home・/home/user・/home/readme.txt・/日本 を持つ FS（UTF-8 の名前は、ターミナルにはバイトのまま出る）。 */
const TREE_IMAGE = JSON.stringify({
  format: 'lrexos-fs',
  version: 1,
  entries: [
    { path: '/dev', type: 'dir' },
    { path: '/home', type: 'dir' },
    { path: '/home/user', type: 'dir' },
    { path: '/home/readme.txt', type: 'file', content: 'aGkK' },
    { path: '/日本', type: 'dir' },
  ],
});

const prompt = (cwd: string) => `lrex:${cwd}$ `;

/** HostFS のファイルの中身（UTF-8 の文字列）。 */
function text(machine: LrexMachine, path: string): string {
  const result = machine.fs?.readFile(path);
  if (result?.ok !== true) {
    throw new Error(`readFile(${path}) failed: ${JSON.stringify(result)}`);
  }
  return new TextDecoder().decode(result.value);
}

/** HostFS に path が無ければ true。 */
function missing(machine: LrexMachine, path: string): boolean {
  return machine.fs?.stat(path).ok === false;
}

/** 1 行を打って、エコーの後に出たもの（コマンドの出力と、次のプロンプト）を返す。 */
function run(machine: LrexMachine, text: string): string {
  const output = machine.line(text);
  expect(output.startsWith(`${text}\n`)).toBe(true);
  return output.slice(text.length + 1);
}

describe('help（要件 CMD-01、docs/architecture.md の AD-19）', () => {
  it('この版で使えるものだけを載せる', () => {
    const machine = new LrexMachine();
    expect(run(machine, 'help')).toBe(`${HELP}${PROMPT}`);
  });

  it('引数は無視する', () => {
    const machine = new LrexMachine();
    expect(run(machine, 'help echo "x y"')).toBe(`${HELP}${PROMPT}`);
  });
});

describe('echo（要件 CMD-01、SH-02）', () => {
  it('引数を 1 つの空白でつなぎ、改行を付けて出す', () => {
    const machine = new LrexMachine();
    expect(run(machine, 'echo hello   world\tagain')).toBe(`hello world again\n${PROMPT}`);
  });

  it('引数が無ければ、改行だけを出す', () => {
    const machine = new LrexMachine();
    expect(run(machine, 'echo')).toBe(`\n${PROMPT}`);
  });

  it('引用符の中の空白と、空の引数を保つ。引用符の中では展開しない', () => {
    const machine = new LrexMachine();
    expect(run(machine, `echo "a  b" '' 'c"d' e"f g"h`)).toBe(`a  b  c"d ef gh\n${PROMPT}`);
    expect(run(machine, 'echo "$HOME" a\\ b *')).toBe(`$HOME a\\ b *\n${PROMPT}`);
  });

  it('オプションは無い', () => {
    const machine = new LrexMachine();
    expect(run(machine, 'echo -n a')).toBe(`-n a\n${PROMPT}`);
  });

  it('引数は 16 個まで（要件 MEM-05）', () => {
    const machine = new LrexMachine();
    expect(run(machine, 'echo 1 2 3 4 5 6 7 8 9 a b c d e f')).toBe(`1 2 3 4 5 6 7 8 9 a b c d e f\n${PROMPT}`);
    expect(run(machine, 'echo 1 2 3 4 5 6 7 8 9 a b c d e f g')).toBe(`lrex: too many arguments\n${PROMPT}`);
  });

  it('127 文字の行を、そのまま扱える', () => {
    const machine = new LrexMachine();
    const word = 'x'.repeat(122);
    expect(run(machine, `echo ${word}`)).toBe(`${word}\n${PROMPT}`);
  });

  it('0x80 以上のバイトを、そのまま出す', () => {
    const machine = new LrexMachine();
    expect(run(machine, 'echo \xE3\x81\x82')).toBe(`\xE3\x81\x82\n${PROMPT}`);
  });
});

describe('空の行と、行の誤り（要件 SH-02、SH-03。docs/architecture.md の AD-18）', () => {
  it('空の行と、空白だけの行は、何もしない', () => {
    const machine = new LrexMachine();
    expect(run(machine, '')).toBe(PROMPT);
    expect(run(machine, ' \t ')).toBe(PROMPT);
  });

  it('行の誤りは lrex: <文> で出し、コマンドを実行しない', () => {
    const machine = new LrexMachine();
    expect(run(machine, 'echo "abc')).toBe(`lrex: unterminated quote\n${PROMPT}`);
    expect(run(machine, 'echo a > b > c')).toBe(`lrex: too many redirections\n${PROMPT}`);
    expect(run(machine, 'echo a >')).toBe(`lrex: missing file name\n${PROMPT}`);
    expect(run(machine, 'cat <<x')).toBe(`lrex: missing file name\n${PROMPT}`);
    expect(run(machine, 'cat >>> x')).toBe(`lrex: missing file name\n${PROMPT}`);
    // 同じ位置で 2 つの誤りが確かになる: 名前の無さが先（最後の記号は、向きの重複でもある。AD-18）
    expect(run(machine, 'cat > a < > b')).toBe(`lrex: missing file name\n${PROMPT}`);
    expect(run(machine, 'cat < a > < b')).toBe(`lrex: missing file name\n${PROMPT}`);
    expect(run(machine, '> out')).toBe(`lrex: missing command\n${PROMPT}`);
    expect(run(machine, 'reboot "')).toBe(`lrex: unterminated quote\n${PROMPT}`);
    // 誤りの後も、次の行は普通に動く
    expect(run(machine, 'echo ok')).toBe(`ok\n${PROMPT}`);
  });

  it('誤りが重なったら、左から読んで最初に確かになったものを出す（要件 ERR-05）', () => {
    const machine = new LrexMachine();
    expect(run(machine, 'cat < a < "b')).toBe(`lrex: too many redirections\n${PROMPT}`);
    expect(run(machine, 'echo "a > > b')).toBe(`lrex: unterminated quote\n${PROMPT}`);
    expect(run(machine, '> out <')).toBe(`lrex: missing file name\n${PROMPT}`);
  });
});

describe('コマンドの探し方とエラーの形（要件 SH-04、SH-05。AD-28）', () => {
  it('HostFS が無ければ、組み込みコマンドに無い名前は I/O error', () => {
    const machine = new LrexMachine({ hostFs: 'none' });
    expect(run(machine, 'hello')).toBe(`hello: I/O error\n${PROMPT}`);
    expect(run(machine, '/bin/ls -l')).toBe(`/bin/ls: I/O error\n${PROMPT}`);
    // 名前は、大文字と小文字を区別し、全体が合うものだけ
    expect(run(machine, 'ECHO a')).toBe(`ECHO: I/O error\n${PROMPT}`);
    expect(run(machine, 'ech a')).toBe(`ech: I/O error\n${PROMPT}`);
    expect(run(machine, 'echoo a')).toBe(`echoo: I/O error\n${PROMPT}`);
  });

  it('HostFS があれば、外部コマンドとして探し、無ければ No such file or directory（Phase 3 Step 2 から）', () => {
    const machine = new LrexMachine();
    expect(run(machine, 'hello')).toBe(`hello: No such file or directory\n${PROMPT}`);
    expect(run(machine, '/bin/ls -l')).toBe(`/bin/ls: No such file or directory\n${PROMPT}`);
    // 実行の道は、tests/z80/program.test.ts が確かめる
  });

});

describe('組み込みコマンドのリダイレクト（要件 SH-03、SH-05、FS-09、ERR-05。docs/architecture.md の AD-31）', () => {
  const tree = () => new LrexMachine({ hostFs: hostFsWith(TREE_IMAGE) });

  it('> は作るか空にして書き、>> は作るか末尾に足す。記号はどこにでも書け、出力は tty に出ない', () => {
    const machine = tree();
    expect(run(machine, 'echo a > /out')).toBe(PROMPT);
    expect(run(machine, 'echo b>>/out')).toBe(PROMPT);
    expect(run(machine, 'pwd >> /out')).toBe(PROMPT);
    expect(run(machine, 'help > /help')).toBe(PROMPT);
    expect(run(machine, '> /new echo x  y')).toBe(PROMPT);
    expect(run(machine, 'echo back')).toBe(`back\n${PROMPT}`);
    expect(text(machine, '/out')).toBe('a\nb\n/\n');
    expect(text(machine, '/help')).toBe(HELP);
    expect(text(machine, '/new')).toBe('x y\n');
    expect(run(machine, 'echo s > /out')).toBe(PROMPT);
    expect(text(machine, '/out')).toBe('s\n');
    expect(run(machine, 'cd /home')).toBe(prompt('/home'));
    expect(run(machine, "echo q > 'my file' < readme.txt")).toBe(prompt('/home'));
    expect(text(machine, '/home/my file')).toBe('q\n');
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('開けなければ <コマンド名>: <文> を出して実行しない。入力を先に開き、開けなければ出力を開かない', () => {
    const machine = tree();
    expect(run(machine, 'echo a < /nosuch > /new')).toBe(`echo: No such file or directory\n${PROMPT}`);
    expect(run(machine, 'echo a > /new < /home')).toBe(`echo: Is a directory\n${PROMPT}`);
    expect(missing(machine, '/new')).toBe(true);
    expect(run(machine, 'echo a > /home')).toBe(`echo: Is a directory\n${PROMPT}`);
    expect(run(machine, 'echo a > /dev/dip')).toBe(`echo: Invalid argument\n${PROMPT}`);
    expect(run(machine, 'echo a > /dev/nosuch')).toBe(`echo: Invalid argument\n${PROMPT}`);
    expect(run(machine, 'reboot < /nosuch')).toBe(`reboot: No such file or directory\n${PROMPT}`);
    // 開いているファイルは、書くためには開けない（FS-09）。中身は変わらない
    expect(run(machine, 'cat < /home/readme.txt > /home/readme.txt')).toBe(`cat: Resource busy\n${PROMPT}`);
    expect(run(machine, 'cat < /home/readme.txt >> /home/readme.txt')).toBe(`cat: Resource busy\n${PROMPT}`);
    expect(text(machine, '/home/readme.txt')).toBe('hi\n');
    // デバイスでは、作る・空にする・追記のフラグを無視する（SC-07）
    expect(run(machine, 'echo t >> /dev/tty < /dev/tty')).toBe(`t\n${PROMPT}`);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('開くのはコマンドを探すより先: 無いコマンドでも出力のファイルを空にする。cd は作ってから移る', () => {
    const machine = tree();
    expect(run(machine, 'echo old > /f')).toBe(PROMPT);
    expect(run(machine, 'nosuch > /f')).toBe(`nosuch: No such file or directory\n${PROMPT}`);
    expect(text(machine, '/f')).toBe('');
    expect(run(machine, 'nosuch < /home')).toBe(`nosuch: Is a directory\n${PROMPT}`);
    expect(run(machine, 'cd /home > /f2')).toBe(prompt('/home'));
    expect(text(machine, '/f2')).toBe('');
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('reboot > f は、f を空にしてから起動し直す（起動の RESET がハンドルを閉じる）', () => {
    const machine = tree();
    expect(run(machine, 'echo old > /f')).toBe(PROMPT);
    expect(run(machine, 'reboot > /f')).toBe(BOOTED);
    expect(text(machine, '/f')).toBe('');
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('FD 0・1 を閉じたまま始まった行でも、FD 0・1 に置き、後始末で閉じたまま戻す', () => {
    const machine = tree();
    const k = new Kernel(machine);
    expect(k.close(0)).toBe(0);
    expect(k.close(1)).toBe(0);
    expect(run(machine, 'echo a > /out < /home/readme.txt')).toBe(PROMPT);
    expect(text(machine, '/out')).toBe('a\n');
    expect(run(machine, 'echo b')).toBe(`echo: Bad file descriptor\n${PROMPT}`);
    expect(machine.fs?.handles()).toEqual([]);
    expect(k.open('/dev/null', O.READ)).toBe(0);
    expect(k.open('/dev/null', O.WRITE)).toBe(1);
    expect(k.open('/dev/null', O.READ)).toBe(3);
  });
});

describe('cd・pwd・プロンプト（要件 CMD-01、BOOT-03、FS-01。docs/architecture.md の 3.2）', () => {
  const tree = () => new LrexMachine({ hostFs: hostFsWith(TREE_IMAGE) });

  it('起動の後は / にいる。pwd は引数を無視する', () => {
    const machine = tree();
    expect(run(machine, 'pwd')).toBe(`/\n${PROMPT}`);
    expect(run(machine, 'pwd a b')).toBe(`/\n${PROMPT}`);
  });

  it('cd で移ると、プロンプトと pwd が変わる（絶対パス・相対パス・..・引数なし）', () => {
    const machine = tree();
    expect(run(machine, 'cd /home')).toBe(prompt('/home'));
    expect(run(machine, 'pwd')).toBe(`/home\n${prompt('/home')}`);
    expect(run(machine, 'cd user')).toBe(prompt('/home/user'));
    expect(run(machine, 'cd ..')).toBe(prompt('/home'));
    expect(run(machine, 'cd ../../..')).toBe(PROMPT);
    expect(run(machine, 'cd //home/./user//')).toBe(prompt('/home/user'));
    expect(run(machine, 'pwd')).toBe(`/home/user\n${prompt('/home/user')}`);
    expect(run(machine, 'cd')).toBe(PROMPT);
    expect(run(machine, 'cd /home nosuch /dev')).toBe(prompt('/home'));
  });

  it('移った後の相対パスは、カレントディレクトリから解決する', () => {
    const machine = tree();
    const k = new Kernel(machine);
    expect(run(machine, 'cd /home')).toBe(prompt('/home'));
    expect(k.cwd()).toBe('/home');
    expect(k.stat('readme.txt').bytes).toEqual([LRX_TYPE.FILE, 3, 0, 0, 0]);
    expect(k.stat('user').bytes[0]).toBe(LRX_TYPE.DIR);
  });

  it('UTF-8 の名前のディレクトリにも移れる（プロンプトには、バイトのまま出る）', () => {
    const machine = tree();
    const name = '\xE6\x97\xA5\xE6\x9C\xAC'; // 「日本」の UTF-8
    expect(run(machine, `cd ${name}`)).toBe(prompt(`/${name}`));
    expect(run(machine, 'pwd')).toBe(`/${name}\n${prompt(`/${name}`)}`);
  });

  it('移れないときは、cd: <エラーの文> を出し、カレントディレクトリを変えない', () => {
    const machine = tree();
    const home = prompt('/home');
    expect(run(machine, 'cd /home')).toBe(home);
    expect(run(machine, 'cd nosuch')).toBe(`cd: No such file or directory\n${home}`);
    expect(run(machine, 'cd readme.txt')).toBe(`cd: Not a directory\n${home}`);
    expect(run(machine, 'cd readme.txt/x')).toBe(`cd: Not a directory\n${home}`);
    expect(run(machine, 'cd ""')).toBe(`cd: No such file or directory\n${home}`);
    expect(run(machine, 'cd /dev/tty')).toBe(`cd: Not a directory\n${home}`);
    expect(run(machine, 'cd /dev/nosuch')).toBe(`cd: No such file or directory\n${home}`);
    expect(run(machine, 'cd /dev/tty/x')).toBe(`cd: Not a directory\n${home}`);
    expect(run(machine, 'cd "a\tb"')).toBe(`cd: Invalid argument\n${home}`);
    expect(run(machine, `cd ${'x'.repeat(64)}`)).toBe(`cd: File name too long\n${home}`);
    expect(run(machine, 'pwd')).toBe(`/home\n${home}`);
    // cd は HostFS のハンドルを残さない
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('/ と /dev は、HostFS が無くても移れる。ほかは I/O error（要件 BOOT-02）', () => {
    const machine = new LrexMachine({ hostFs: 'none' });
    expect(run(machine, 'cd /dev')).toBe(prompt('/dev'));
    expect(run(machine, 'pwd')).toBe(`/dev\n${prompt('/dev')}`);
    expect(run(machine, 'cd ..')).toBe(PROMPT);
    expect(run(machine, 'cd /home')).toBe(`cd: I/O error\n${PROMPT}`);
    expect(run(machine, 'cd dev')).toBe(prompt('/dev'));
  });

  it('127 バイトのカレントディレクトリ（要件 FS-02）。そこからは 1 文字の名前も足せない', () => {
    const a63 = 'a'.repeat(63);
    const b62 = 'b'.repeat(62);
    const dir = `/${a63}/${b62}`;
    expect(dir.length).toBe(127);
    const image = JSON.stringify({
      format: 'lrexos-fs',
      version: 1,
      entries: [{ path: '/dev', type: 'dir' }, { path: `/${a63}`, type: 'dir' }, { path: dir, type: 'dir' }],
    });
    const machine = new LrexMachine({ hostFs: hostFsWith(image) });
    expect(run(machine, `cd ${a63}`)).toBe(prompt(`/${a63}`));
    expect(run(machine, `cd ${b62}`)).toBe(prompt(dir));
    expect(run(machine, 'pwd')).toBe(`${dir}\n${prompt(dir)}`);
    expect(run(machine, 'cd x')).toBe(`cd: File name too long\n${prompt(dir)}`);
    expect(run(machine, 'cd ..')).toBe(prompt(`/${a63}`));
  });

  it('Ctrl-C はカレントディレクトリを変えない。reboot は / に戻す（要件 BOOT-04）', () => {
    const machine = tree();
    expect(run(machine, 'cd /home')).toBe(prompt('/home'));
    expect(machine.type('echo lost')).toBe('echo lost');
    expect(machine.sendBreak()).toBe(`^C\n${prompt('/home')}`);
    expect(run(machine, 'pwd')).toBe(`/home\n${prompt('/home')}`);
    expect(run(machine, 'reboot')).toBe(BOOTED);
    expect(run(machine, 'pwd')).toBe(`/\n${PROMPT}`);
  });
});

describe('組み込みコマンドの出力の道（docs/architecture.md の AD-26）', () => {
  /** FD を閉じて、path を書くために開き直す（空いている最小の番号に入るので、同じ番号になる）。 */
  function fileTo(k: Kernel, fd: number, path: string): void {
    expect(k.close(fd)).toBe(0);
    expect(k.open(path, O.WRITE | O.CREATE | O.TRUNC)).toBe(fd);
  }

  it('出力は FD 1 に書く（ファイルには LF のまま入り、コンソールにはプロンプトだけが出る）', () => {
    const machine = new LrexMachine({ hostFs: hostFsWith(TREE_IMAGE) });
    const k = new Kernel(machine);
    fileTo(k, 1, '/out');
    expect(run(machine, 'echo hi  "there you"')).toBe(PROMPT);
    expect(run(machine, 'pwd')).toBe(PROMPT);
    expect(run(machine, 'help')).toBe(PROMPT);
    expect(run(machine, 'cd /home')).toBe(prompt('/home'));
    expect(run(machine, 'pwd')).toBe(prompt('/home'));
    expect(k.close(1)).toBe(0);
    expect(text(machine, '/out')).toBe(`hi there you\n/\n${HELP}/home\n`);
  });

  it('エラーの文は FD 2 に書く（コマンドのエラー、行の誤り、無いコマンド）', () => {
    const machine = new LrexMachine({ hostFs: hostFsWith(TREE_IMAGE) });
    const k = new Kernel(machine);
    fileTo(k, 2, '/err');
    expect(run(machine, 'cd /nosuch')).toBe(PROMPT);
    expect(run(machine, 'echo "x')).toBe(PROMPT);
    expect(run(machine, 'nosuch')).toBe(PROMPT);
    expect(run(machine, 'echo a < /nosuch')).toBe(PROMPT);
    expect(k.close(2)).toBe(0);
    expect(text(machine, '/err')).toBe(
      'cd: No such file or directory\nlrex: unterminated quote\nnosuch: No such file or directory\n' +
        'echo: No such file or directory\n',
    );
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('FD 1 に書けなければ、<名前>: <エラーの文> を FD 2 に出す', () => {
    const machine = new LrexMachine();
    const k = new Kernel(machine);
    expect(k.close(1)).toBe(0);
    expect(run(machine, 'echo a')).toBe(`echo: Bad file descriptor\n${PROMPT}`);
    expect(run(machine, 'help')).toBe(`help: Bad file descriptor\n${PROMPT}`);
    expect(run(machine, 'pwd')).toBe(`pwd: Bad file descriptor\n${PROMPT}`);
    expect(run(machine, 'cd /dev')).toBe(prompt('/dev')); // cd は書かない
    // /dev/led: 正しい行は LED に出る。誤りの行は EINVAL（docs/syscall.md の 4.3。Phase 3 までは ENOSYS だった）
    expect(k.open('/dev/led', O.WRITE)).toBe(1);
    expect(run(machine, 'echo 255')).toBe(prompt('/dev'));
    expect(machine.board.leds.getState().value).toBe(255);
    expect(run(machine, 'echo 256')).toBe(`echo: Invalid argument\n${prompt('/dev')}`);
    expect(run(machine, 'pwd')).toBe(`pwd: Invalid argument\n${prompt('/dev')}`);
    expect(machine.board.leds.getState().value).toBe(255);
    expect(k.close(1)).toBe(0);
    // /dev/null は、すべてを受けて捨てる
    expect(k.open('/dev/null', O.WRITE)).toBe(1);
    expect(run(machine, 'echo a')).toBe(prompt('/dev'));
    expect(run(machine, 'help')).toBe(prompt('/dev'));
  });

  it('FD 2 にも書けなければ、何も出さずに次の行へ進む', () => {
    const machine = new LrexMachine();
    const k = new Kernel(machine);
    expect(k.close(1)).toBe(0);
    expect(k.close(2)).toBe(0);
    expect(run(machine, 'echo a')).toBe(PROMPT);
    expect(run(machine, 'cd /nosuch')).toBe(PROMPT);
    expect(run(machine, 'echo "x')).toBe(PROMPT);
    expect(k.open('/dev/tty', O.WRITE)).toBe(1);
    expect(run(machine, 'echo ok')).toBe(`ok\n${PROMPT}`);
  });
});

describe('reboot（要件 BOOT-04、CMD-01。docs/architecture.md の 3.1・AD-20）', () => {
  it('起動と同じ表示を出して、プロンプトに戻る', () => {
    const machine = new LrexMachine();
    expect(run(machine, 'reboot')).toBe(BOOTED);
    expect(run(machine, 'echo ok')).toBe(`ok\n${PROMPT}`);
  });

  it('引数は無視する', () => {
    const machine = new LrexMachine();
    expect(run(machine, 'reboot now -f')).toBe(BOOTED);
  });

  it('Reset と同じ入口（0x0000）から入り直す（docs/bios.md の 3 章）', () => {
    const machine = new LrexMachine();
    // 0x0000 の「jp boot」を HALT に置き換えておく: reboot が 0x0000 を通れば、そこで止まる
    machine.board.memory.load(0x0000, [0x76]);
    machine.board.uart.receive(Array.from('reboot\r', (c) => c.charCodeAt(0)));
    const result = machine.run();
    expect(result.halted).toBe(true);
    expect(lf(result.text)).toBe('reboot\n');
    expect(machine.board.cpu.pc).toBe(0x0001); // HALT の次の番地で止まっている
  });

  it('起動のたびに、HostFS へ RESET と GET_VERSION を送る', () => {
    const hostfs = new VersionOnlyHostFs(1);
    const machine = new LrexMachine({ devices: [[HOSTFS_PORTS, hostfs]] });
    expect(run(machine, 'reboot')).toBe(banner('HostFS (protocol 1)'));
    expect(hostfs.commands).toEqual([0x01, 0x02, 0x01, 0x02]);
  });

  it('Enter が CR LF でも、起動の後に空の行が増えない（受信に残った LF を捨てる）', () => {
    const machine = new LrexMachine();
    expect(machine.type('reboot\r\n')).toBe(`reboot\n${BOOTED}`);
    expect(machine.board.uart.getState().rxCount).toBe(0);
  });

  it('reboot の後ろに続けて打ってあった行は、捨てる', () => {
    const machine = new LrexMachine();
    expect(machine.type('reboot\r\necho typed-ahead\r\n')).toBe(`reboot\n${BOOTED}`);
    expect(machine.board.uart.getState().rxCount).toBe(0);
    expect(run(machine, 'echo ok')).toBe(`ok\n${PROMPT}`);
  });

  it('LF が reboot より後に届いた場合は、空の行が 1 つ増える（防がない）', () => {
    const machine = new LrexMachine();
    expect(machine.type('reboot\r')).toBe(`reboot\n${BOOTED}`);
    expect(machine.type('\n')).toBe(`\n${PROMPT}`);
  });

  it('入力の途中の状態を持ち越さない（行のバッファ、CR の印）', () => {
    const machine = new LrexMachine();
    machine.type('echo a\r'); // CR の印が立ったまま
    expect(run(machine, 'reboot')).toBe(BOOTED);
    // 起動は CR の印を消すので、LF は空の行になる
    expect(machine.type('\n')).toBe(`\n${PROMPT}`);
    // 127 文字まで入る
    expect(machine.type('x'.repeat(130))).toBe('x'.repeat(127));
  });

  it('何度くり返しても、スタックの使用量が増えない（SP を初期化し直す）', () => {
    const machine = new LrexMachine();
    run(machine, 'reboot');
    run(machine, 'echo a b c');
    const once = machine.stackUsed();
    for (let count = 0; count < 20; count++) {
      expect(run(machine, 'reboot')).toBe(BOOTED);
      run(machine, 'echo a b c');
    }
    expect(machine.stackUsed()).toBe(once);
    expect(lf(machine.output).split('LrexOS v').length - 1).toBe(22);
  });
});
