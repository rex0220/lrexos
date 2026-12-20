// エラーの表示の一覧（docs/architecture.md の AD-33。Phase 4 Step 5）を、行ごとに、初期 FS（build/rootfs.json）で起動した
// OS で確かめる（要件 SH-05、SH-06、ERR-03、ERR-04、CMD-03）。
//
// - 文が端末に 1 行で出て、標準出力には何も出ないこと: 標準出力をファイルへ向け、そのファイルが空のままか、
//   作られないことを見る（エラーの文は FD 2。AD-26・SC-21）。行の誤りとリダイレクトを開く誤りでは、どの段も
//   実行しないので、出力のファイルを作らない（入力を先に開く。AD-31）。
// - 文を FD 2 に出すこと: 起動の後に FD 2 を /home/err に替えて同じ行を打ち、文がそのファイルにだけ入り、端末には
//   プロンプトだけが出ることを見る。行の誤り・段の断り・リダイレクトを開く誤り・一時ファイルの誤りは、FD 1 も
//   tty のまま出るので、上の確かめ方だけでは FD 2 か分からない（Codex T4-m05）。
// - 文の部分は、名前の部分と分けて、errtext.h の文か、shell/parse.c の 5 つの文か、2 つの固定の部分であること。
// - 外部コマンドは /bin/<名前> と打ち、文の名前が打った名前ではなく、コマンドの名前になること（SC-31）。
// - 終了コード（program_exit の HL）: grep は 2、ほかの 10 本は 1。組み込みコマンドとシェルの誤りは、アプリが
//   動かないので無い。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { O } from './bios';
import { runWithStatus } from './commands';
import { Kernel } from './kernel';
import { LrexMachine, PROMPT, hostFsWith } from './machine';

const ROOTFS = readFileSync(new URL('../../build/rootfs.json', import.meta.url), 'utf8');
const OUT = '/home/out';
const ERR = '/home/err';

/** エラー番号の文（include/lrexos/errtext.h。syscall.md SC-15）と、行の誤りの文（shell/parse.c） */
const ERRTEXT = [
  ...readFileSync(new URL('../../include/lrexos/errtext.h', import.meta.url), 'utf8').matchAll(/X\(E[A-Z]+, "([^"]+)"\)/g),
].map((match) => match[1] ?? '');
const PARSE_TEXT = [
  ...readFileSync(new URL('../../shell/parse.c', import.meta.url), 'utf8').matchAll(/return "([^"]+)";/g),
].map((match) => match[1] ?? '');

/** 初期 FS から、path とその下を除いたイメージ。 */
function rootfsWithout(path: string): string {
  const image = JSON.parse(ROOTFS) as { entries: { path: string }[] };
  image.entries = image.entries.filter((entry) => entry.path !== path && !entry.path.startsWith(`${path}/`));
  return JSON.stringify(image);
}

/** ファイル path（既定は標準出力の OUT）の中身（無ければ undefined）。 */
function outFile(machine: LrexMachine, path = OUT): string | undefined {
  const read = machine.fs?.readFile(path);
  return read?.ok === true ? new TextDecoder().decode(read.value) : undefined;
}

/** 行の段ごとのコマンドの名前（リダイレクトの記号と名前を除いた最初の語。`""` は空）。行の誤りの行にも使う。 */
function stageCommands(line: string): string[] {
  const commands: string[] = [];
  for (const stage of line.split('|')) {
    const words = stage.split(' ').filter((word) => word !== '');
    for (let index = 0; index < words.length; index++) {
      const word = words[index] ?? '';
      if (word === '<' || word === '>' || word === '>>') {
        index++;
        continue;
      }
      commands.push(word === '""' ? '' : word);
      break;
    }
  }
  return commands;
}

/**
 * 文の出所（AD-33 の表の種類）。名前の部分と文の部分に分け、文の部分は ERRTEXT・PARSE_TEXT・固定の部分から、
 * 名前の部分は、打った行の段のコマンドの名前か、その `/bin/<名前>` の名前から来ていることを確かめる（ファイルの
 * 名前などのほかの語は認めない。Codex E1-m01）。段を断る文の名前は、段のコマンドのうち cd・reboot だけ。当たらなければ 'bad'。
 */
function source(message: string, line: string): 'parse' | 'refused' | 'pipe' | 'name' | 'bad' {
  const commands = stageCommands(line);
  const names = [...commands, ...commands.filter((word) => word.startsWith('/bin/')).map((word) => word.slice(5))];
  if (message.startsWith('lrex: ') && PARSE_TEXT.includes(message.slice(6))) {
    return 'parse';
  }
  const refused = /^lrex: (.*): not allowed in a pipeline$/.exec(message)?.[1];
  if (refused !== undefined) {
    return (refused === 'cd' || refused === 'reboot') && commands.includes(refused) ? 'refused' : 'bad';
  }
  if (message.startsWith('lrex: pipe: ') && ERRTEXT.includes(message.slice(12))) {
    return 'pipe';
  }
  const text = ERRTEXT.find((candidate) => message.endsWith(`: ${candidate}`));
  if (text === undefined) {
    return 'bad';
  }
  return names.includes(message.slice(0, message.length - text.length - 2)) ? 'name' : 'bad';
}

interface Row {
  /** 打つ行 */
  line: string;
  /** 端末に出る 1 行（LF を除く） */
  message: string;
  /** 終了コード（アプリが動かなければ undefined） */
  status?: number;
  /** 出力のファイル: 'none' は作られない、'empty' は空（どちらも、標準出力に何も出ていない） */
  out: 'none' | 'empty';
  /** 起動に使う FS イメージ（既定は初期 FS） */
  image?: string;
}

/** AD-33 の表の行の順。 */
const ROWS: readonly [string, readonly Row[]][] = [
  [
    'lrex: <行の誤りの文>（AD-18。5 種類。コマンドを実行しない）',
    [
      { line: `echo "abc > ${OUT}`, message: 'lrex: unterminated quote', out: 'none' },
      { line: `echo 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 > ${OUT}`, message: 'lrex: too many arguments', out: 'none' },
      { line: `cat < a < b > ${OUT}`, message: 'lrex: too many redirections', out: 'none' },
      { line: `echo a > ${OUT} <`, message: 'lrex: missing file name', out: 'none' },
      { line: `> ${OUT}`, message: 'lrex: missing command', out: 'none' },
    ],
  ],
  [
    'lrex: <名前>: not allowed in a pipeline（AD-24。どの段も実行しない）',
    [
      { line: `ls | cd /home > ${OUT}`, message: 'lrex: cd: not allowed in a pipeline', out: 'none' },
      { line: `reboot | cat > ${OUT}`, message: 'lrex: reboot: not allowed in a pipeline', out: 'none' },
    ],
  ],
  [
    'lrex: pipe: <エラーの文>（AD-23。一時ファイルを作れない。出力のリダイレクトは先に開いている）',
    [{ line: `echo a | cat > ${OUT}`, message: 'lrex: pipe: No such file or directory', out: 'empty', image: rootfsWithout('/tmp') }],
  ],
  [
    '<名前>: <エラーの文>（リダイレクトを開く。AD-31。< は最初の段、>・>> は最後の段の打った名前）',
    [
      { line: `cat < /home/nosuch > ${OUT}`, message: 'cat: No such file or directory', out: 'none' },
      { line: `nosuch < /home/nosuch | cat > ${OUT}`, message: 'nosuch: No such file or directory', out: 'none' },
      { line: 'nosuch | /bin/echo a > /dev/dip', message: '/bin/echo: Invalid argument', out: 'none' },
      { line: 'echo a >> /nosuch/out', message: 'echo: No such file or directory', out: 'none' },
    ],
  ],
  [
    '<名前>: <エラーの文>（コマンドを探す・ローダー・組み込みコマンド。AD-28・AD-26。打った名前）',
    [
      { line: `nosuch > ${OUT}`, message: 'nosuch: No such file or directory', out: 'empty' },
      { line: `./nosuch > ${OUT}`, message: './nosuch: No such file or directory', out: 'empty' },
      { line: `/home/readme.txt > ${OUT}`, message: '/home/readme.txt: Exec format error', out: 'empty' },
      { line: `/home > ${OUT}`, message: '/home: Is a directory', out: 'empty' },
      { line: `"" > ${OUT}`, message: ': Is a directory', out: 'empty' },
      { line: `cd /home/readme.txt > ${OUT}`, message: 'cd: Not a directory', out: 'empty' },
      { line: `cd /nosuch > ${OUT}`, message: 'cd: No such file or directory', out: 'empty' },
      { line: 'echo 300 > /dev/led', message: 'echo: Invalid argument', out: 'none' },
      { line: 'help > /dev/led', message: 'help: Invalid argument', out: 'none' },
      { line: 'pwd > /dev/led', message: 'pwd: Invalid argument', out: 'none' },
    ],
  ],
  [
    '<名前>: <エラーの文>（外部コマンドの入力・出力のエラー。SC-31・SC-21。コマンドの名前）',
    [
      { line: `/bin/ls /nosuch > ${OUT}`, message: 'ls: No such file or directory', status: 1, out: 'empty' },
      { line: `/bin/cat /nosuch > ${OUT}`, message: 'cat: No such file or directory', status: 1, out: 'empty' },
      { line: `/bin/cp /nosuch /home/x > ${OUT}`, message: 'cp: No such file or directory', status: 1, out: 'empty' },
      { line: `/bin/rm /nosuch > ${OUT}`, message: 'rm: No such file or directory', status: 1, out: 'empty' },
      { line: `/bin/mkdir /home > ${OUT}`, message: 'mkdir: File exists', status: 1, out: 'empty' },
      { line: '/bin/uname > /dev/led', message: 'uname: Invalid argument', status: 1, out: 'none' },
      { line: '/bin/hello > /dev/led', message: 'hello: Invalid argument', status: 1, out: 'none' },
      { line: `/bin/grep a /nosuch > ${OUT}`, message: 'grep: No such file or directory', status: 2, out: 'empty' },
      { line: `/bin/wc /nosuch > ${OUT}`, message: 'wc: No such file or directory', status: 1, out: 'empty' },
      { line: `/bin/head /nosuch > ${OUT}`, message: 'head: No such file or directory', status: 1, out: 'empty' },
      { line: `/bin/hexdump /nosuch > ${OUT}`, message: 'hexdump: No such file or directory', status: 1, out: 'empty' },
    ],
  ],
  [
    '<名前>: Invalid argument（外部コマンドの引数の誤り。SC-24。何も読み書きしない）',
    [
      { line: `/bin/ls / /home > ${OUT}`, message: 'ls: Invalid argument', status: 1, out: 'empty' },
      { line: `/bin/cp /home/readme.txt > ${OUT}`, message: 'cp: Invalid argument', status: 1, out: 'empty' },
      { line: `/bin/rm > ${OUT}`, message: 'rm: Invalid argument', status: 1, out: 'empty' },
      { line: `/bin/mkdir > ${OUT}`, message: 'mkdir: Invalid argument', status: 1, out: 'empty' },
      { line: `/bin/grep > ${OUT}`, message: 'grep: Invalid argument', status: 2, out: 'empty' },
      { line: `/bin/head -n x /home/readme.txt > ${OUT}`, message: 'head: Invalid argument', status: 1, out: 'empty' },
      { line: `/bin/head /home/readme.txt /home/readme.txt > ${OUT}`, message: 'head: Invalid argument', status: 1, out: 'empty' },
    ],
  ],
];

/** ROWS の順の、表の種類（source の値） */
const KINDS = ['parse', 'refused', 'pipe', 'name', 'name', 'name', 'name'] as const;

describe('エラーの表示の一覧（docs/architecture.md の AD-33。要件 SH-05、ERR-03、CMD-03）', () => {
  for (const [form, rows] of ROWS) {
    describe(form, () => {
      it.each(rows)('$line', ({ line, message, status, out, image }) => {
        const machine = new LrexMachine({ hostFs: hostFsWith(image ?? ROOTFS) });
        expect(runWithStatus(machine, line)).toEqual({ output: `${message}\n${PROMPT}`, status });
        expect(outFile(machine)).toBe(out === 'none' ? undefined : '');
        expect(machine.fs?.handles()).toEqual([]);
      });

      it.each(rows)('FD 2 をファイルにすると、文はそこにだけ入る: $line', ({ line, message, status, out, image }) => {
        const machine = new LrexMachine({ hostFs: hostFsWith(image ?? ROOTFS) });
        const k = new Kernel(machine);
        expect(k.close(2)).toBe(0);
        expect(k.open(ERR, O.WRITE | O.CREATE)).toBe(2);
        expect(runWithStatus(machine, line)).toEqual({ output: PROMPT, status });
        expect(outFile(machine)).toBe(out === 'none' ? undefined : '');
        expect(k.close(2)).toBe(0);
        expect(outFile(machine, ERR)).toBe(`${message}\n`);
        expect(machine.fs?.handles()).toEqual([]);
      });
    });
  }

  it('文は ASCII で、LF で終わる 1 行（要件 ERR-04）。名前の部分と文の部分が、表の種類の作り方に当たる', () => {
    expect(ERRTEXT).toHaveLength(17);
    expect(PARSE_TEXT).toHaveLength(5);
    expect(ROWS).toHaveLength(KINDS.length);
    ROWS.forEach(([, rows], index) => {
      for (const { line, message } of rows) {
        expect(message).toMatch(/^[\x20-\x7e]+$/);
        expect(source(message, line), message).toBe(KINDS[index]);
      }
    });
    // 名前が lrex でも、名前の部分と文の部分で見分ける（Codex T4-m05。文の形だけでは出所を決められない）
    expect(source('lrex: No such file or directory', 'lrex')).toBe('name');
    expect(source('lrex: No such file or directory', 'cat')).toBe('bad');
    expect(source('cat: I/O error', '/bin/cat /home/x')).toBe('name');
    expect(source('cat: Unknown text', 'cat')).toBe('bad');
    expect(source('lrex: pipe: Unknown text', 'a | b')).toBe('bad');
    expect(source('lrex: ls: not allowed in a pipeline', 'cd | cat')).toBe('bad');
    // 名前の部分は、段のコマンドの名前だけ（Codex E1-m01）
    expect(source('/nosuch: No such file or directory', '/bin/cat /nosuch')).toBe('bad');
    expect(source('lrex: cat: not allowed in a pipeline', 'cd | cat')).toBe('bad');
    expect(source('lrex: cd: not allowed in a pipeline', 'ls | cat /home/cd')).toBe('bad');
    expect(source('out: Is a directory', 'echo a > out')).toBe('bad');
    expect(source('echo: Is a directory', '> out echo a')).toBe('name');
    expect(source('cat: No such file or directory', 'nosuch < f | cat > out')).toBe('name');
    expect(stageCommands('nosuch < /home/nosuch | /bin/cat > /home/out')).toEqual(['nosuch', '/bin/cat']);
    expect(stageCommands('"" > /home/out')).toEqual(['']);
    expect(stageCommands('> /home/out')).toEqual([]);
  });
});
