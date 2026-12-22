// 要件 TST-02 の、項目を通した確かめ（Phase 6 Step 1。docs/architecture.md の付録 D）。
//
// TST-02 の 12 項目とテストの対応は、付録 D の表が決める。ここには、対応を調べて足りなかったものを置く。
// どれも、初期 FS（build/rootfs.json）の本物のコマンドを、シェルの行で動かす。
//
// - 項目 1・2: 起動から、複数の階層のファイルの作成・読み出し・追記・コピー・削除までを、1 回の起動の中で、
//   絶対パスと相対パスとリダイレクトを混ぜて通す（それぞれの動きは、ほかのテストが細かく確かめている）。
// - 項目 3: 外部コマンド・失敗・パイプ・リダイレクトを、FD（8 個）とハンドル（16 個）の上限より多くくり返す。
// - 項目 7: `-` で始まる引数を、オプションとして扱わないこと（要件 CMD-03）を、外部コマンド 11 本のすべてで確かめる。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bytes, fileDigests, readFile, runWithStatus } from './commands';
import { LrexMachine, PROMPT, VERSION, banner, hostFsWith, lf } from './machine';

const ROOTFS = readFileSync(new URL('../../build/rootfs.json', import.meta.url), 'utf8');

/** ホストの側から files を置いた初期 FS で起動する。 */
function boot(files: Readonly<Record<string, Uint8Array>> = {}): LrexMachine {
  const fs = hostFsWith(ROOTFS);
  for (const [path, data] of Object.entries(files)) {
    expect(fs.writeFile(path, data).ok).toBe(true);
  }
  return new LrexMachine({ hostFs: fs });
}

function hostFs(machine: LrexMachine) {
  if (machine.fs === undefined) {
    throw new Error('no HostFS');
  }
  return machine.fs;
}

const text = (machine: LrexMachine, path: string) => new TextDecoder().decode(readFile(hostFs(machine), path));

describe('項目 1・2: 起動から、複数の階層のファイルの操作まで（要件 BOOT-01、BOOT-03、EXE-06、FS-01、FS-05、SH-03）', () => {
  it('絶対パス・相対パス・リダイレクトを混ぜて、作る・読む・足す・写す・消す', () => {
    const machine = boot();
    const before = fileDigests(hostFs(machine));
    expect(lf(machine.boot.text)).toBe(banner('HostFS (protocol 1)'));
    let prompt = PROMPT;
    /** 外部コマンドの行を打ち、出力と終了の値を確かめる。 */
    const run = (line: string, output: string, status = 0) =>
      expect(runWithStatus(machine, line), line).toEqual({ output: `${output}${prompt}`, status });
    /** 組み込みコマンドの行（アプリが動かないので、終了の値は無い）。 */
    const builtin = (line: string, output = '') =>
      expect(runWithStatus(machine, line), line).toEqual({ output: `${output}${prompt}`, status: undefined });
    const cd = (path: string, now: string) => {
      prompt = `lrex:${now}$ `;
      builtin(`cd ${path}`);
    };

    run('hello', 'Hello from a C application!\n'); // C のプログラムが終わると、シェルに戻る
    run('mkdir /home/a home/a/b ./home/a/b/c', '');
    cd('home/a', '/home/a');
    builtin('echo one > b/c/f'); // 相対パスで作る
    builtin('echo two >> /home/a/b/c/f'); // 絶対パスで足す
    run('cat b/c/f', 'one\ntwo\n');
    cd('b/c', '/home/a/b/c');
    run('cat ../../../a/./b/c/f', 'one\ntwo\n');
    run('cp f ../g', '');
    run('cat < /home/a/b/g > ../../h', '');
    run('ls /home/a', 'b  h\n');
    run('ls ..', 'c  g\n');
    expect(text(machine, '/home/a/h')).toBe('one\ntwo\n'); // ホストの側からも、同じ中身
    builtin('echo three > f'); // 空にして書く。写した先は変わらない
    run('cat f ../g', 'three\none\ntwo\n');
    run('rm f ../g /home/a/h', '');
    run('cat f', 'cat: No such file or directory\n', 1);
    run('ls', '');
    run('ls ..', 'c\n');
    run('ls ../..', 'b\n');
    cd('/', '/');
    builtin('pwd', '/\n');

    // 作ったディレクトリのほかは、初めのまま。ハンドルは残らない
    expect(fileDigests(hostFs(machine))).toEqual({ ...before, '/home/a': 'dir', '/home/a/b': 'dir', '/home/a/b/c': 'dir' });
    expect(hostFs(machine).handles()).toEqual([]);
  });
});

describe('項目 3: 続けて実行した後の、資源の解放（要件 EXE-06、SH-07）', () => {
  it('成功・失敗・パイプ・リダイレクトを、FD とハンドルの上限より多くくり返しても、結果が変わらず、何も残らない', () => {
    const machine = boot({ '/home/text': bytes('milk\neggs\n') });
    const before = fileDigests(hostFs(machine));
    const lines: readonly (readonly [string, string])[] = [
      ['cat /home/text', 'milk\neggs\n'],
      ['cat /home/text /home/nosuch', 'milk\neggs\ncat: No such file or directory\n'],
      ['cat /home/text | grep milk | wc', '      1       1       5\n'],
      ['cp /home/text /home/copy', ''],
      ['cp /home/text /home', 'cp: Is a directory\n'],
      ['cp /home/text /home/text', 'cp: Resource busy\n'], // 元（FD 3）を開いたまま終わる。OS の後始末が閉じる（SC-17）
      ['head -n 1 < /home/copy > /home/line', ''],
      ['grep eggs /home/line', ''],
      ['ls /home > /dev/null', ''],
      ['rm /home/copy /home/line', ''],
      ['/home/text', '/home/text: Exec format error\n'],
      ['nosuch', 'nosuch: No such file or directory\n'],
    ];
    for (let round = 1; round <= 20; round++) {
      for (const [line, output] of lines) {
        expect(machine.line(line), `round ${round}`).toBe(`${line}\n${output}${PROMPT}`);
        expect(hostFs(machine).handles(), `round ${round}: ${line}`).toEqual([]);
      }
    }
    expect(fileDigests(hostFs(machine))).toEqual(before); // 一時ファイルも残らない
  });
});

describe('項目 7: `-` で始まる引数を、オプションとして扱わない（要件 CMD-03。オプションは ls の -1 と head の -n だけ）', () => {
  const HOME = 'lrex:/home$ ';
  const row = (lines: number, words: number, size: number, name: string) =>
    `${[lines, words, size].map((value) => String(value).padStart(7)).join(' ')} ${name}\n`;

  /** 打つ行、出力、終了の値。/home に、`-` で始まる名前のファイルがある。 */
  const cases: readonly (readonly [string, string, number])[] = [
    ['hello -n -h', 'Hello from a C application!\n-n\n-h\n', 0],
    ['ls -a', '-a\n', 0],
    ['ls -1 -a', '-a\n', 0],
    ['ls -a -1', 'ls: Invalid argument\n', 1], // -1 も、パスの位置ではパス（2 つ目のパスになる）
    ['cat -n', 'n file\n', 0],
    ['cat -n f', 'n file\nf file\na -v b\n', 0],
    ['cp -r out', '', 0],
    ['cp -r f out', 'cp: Invalid argument\n', 1], // 3 つの引数
    ['rm -f', '', 0],
    ['mkdir -p', '', 0],
    ['uname -a', `LrexOS ${VERSION} z80\n`, 0],
    ['grep -v f', 'a -v b\n', 0], // f の 2 行から "-v" を探す
    ['grep file -n f', '-n:n file\nf:f file\n', 0],
    ['wc -l', row(1, 2, 7, '-l'), 0],
    ['wc -l f', `${row(1, 2, 7, '-l')}${row(2, 5, 14, 'f')}${row(3, 7, 21, 'total')}`, 0],
    ['head -5', 'five\n', 0],
    ['head -5 f', 'head: Invalid argument\n', 1], // 2 つのファイル
    ['head f -n', 'head: Invalid argument\n', 1], // -n は、書式の位置（ほかの引数の前）だけ
    ['hexdump -C', '00000000  43 0A                                             |C.|\n', 0],
  ];

  it.each(cases)('%s', (line, output, status) => {
    const machine = boot({
      '/home/f': bytes('f file\na -v b\n'),
      '/home/-a': bytes('a\n'),
      '/home/-n': bytes('n file\n'),
      '/home/-r': bytes('r file\n'),
      '/home/-f': bytes('f\n'),
      '/home/-l': bytes('l file\n'),
      '/home/-5': bytes('five\n'),
      '/home/-C': bytes('C\n'),
    });
    const before = fileDigests(hostFs(machine));
    expect(machine.line('cd /home')).toBe(`cd /home\n${HOME}`);
    expect(runWithStatus(machine, line)).toEqual({ output: `${output}${HOME}`, status });
    // ファイルを変えるのは、cp・rm・mkdir が、`-` で始まる名前を、名前として扱ったときだけ
    const after = { ...before };
    if (line === 'cp -r out') {
      after['/home/out'] = before['/home/-r'] ?? '';
    } else if (line === 'rm -f') {
      delete after['/home/-f'];
    } else if (line === 'mkdir -p') {
      after['/home/-p'] = 'dir';
    }
    expect(fileDigests(hostFs(machine))).toEqual(after);
  });

  it('外部コマンド 11 本のすべてを確かめている', () => {
    const names = new Set(cases.map(([line]) => line.split(' ')[0]));
    expect([...names].sort()).toEqual(['cat', 'cp', 'grep', 'head', 'hello', 'hexdump', 'ls', 'mkdir', 'rm', 'uname', 'wc']);
  });
});
