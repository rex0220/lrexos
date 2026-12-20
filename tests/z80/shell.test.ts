// シェルの行の解析と、組み込みコマンド（help・echo・reboot）を、Z80 で動かして確かめる。
// （docs/architecture.md の 3.2、AD-18〜AD-20。要件 SH-02〜SH-05、CMD-01、BOOT-04、ERR-03）
import { describe, expect, it } from 'vitest';
import { HOSTFS_PORTS, LrexMachine, PROMPT, VersionOnlyHostFs, banner, lf } from './machine';

/** 既定のボード（lrexos モードと本物の HostFS）の起動の表示。 */
const BOOTED = banner('HostFS (protocol 1)');

const HELP = [
  'Built-in commands:',
  '  help            show this help',
  '  echo [arg...]   print the arguments',
  '  reboot          restart the OS',
  '',
].join('\n');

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

describe('コマンドの探し方とエラーの形（要件 SH-04、SH-05。Phase 1 の仮の動き）', () => {
  it('HostFS が無ければ、組み込みコマンドに無い名前は I/O error', () => {
    const machine = new LrexMachine({ hostFs: 'none' });
    expect(run(machine, 'hello')).toBe(`hello: I/O error\n${PROMPT}`);
    expect(run(machine, '/bin/ls -l')).toBe(`/bin/ls: I/O error\n${PROMPT}`);
    // 名前は、大文字と小文字を区別し、全体が合うものだけ
    expect(run(machine, 'ECHO a')).toBe(`ECHO: I/O error\n${PROMPT}`);
    expect(run(machine, 'ech a')).toBe(`ech: I/O error\n${PROMPT}`);
    expect(run(machine, 'echoo a')).toBe(`echoo: I/O error\n${PROMPT}`);
  });

  it('HostFS があっても、外部プログラムの実行は Phase 3 まで Function not implemented', () => {
    const machine = new LrexMachine();
    expect(run(machine, 'hello')).toBe(`hello: Function not implemented\n${PROMPT}`);
    expect(run(machine, '/bin/ls -l')).toBe(`/bin/ls: Function not implemented\n${PROMPT}`);
  });

  it('リダイレクトのある行は、Phase 4 まで Function not implemented で、実行しない', () => {
    const machine = new LrexMachine();
    expect(run(machine, 'echo a > out')).toBe(`echo: Function not implemented\n${PROMPT}`);
    expect(run(machine, 'echo a>>out')).toBe(`echo: Function not implemented\n${PROMPT}`);
    expect(run(machine, 'help < in')).toBe(`help: Function not implemented\n${PROMPT}`);
    // 無いコマンドでも、リダイレクトのエラーが先。reboot も実行しない
    expect(run(machine, 'nosuch > out')).toBe(`nosuch: Function not implemented\n${PROMPT}`);
    expect(run(machine, 'reboot > out')).toBe(`reboot: Function not implemented\n${PROMPT}`);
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
