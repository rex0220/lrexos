// Makefile の決まりのテスト（docs/architecture.md の 5.1、AD-01、AD-22。docs/abi-z80.md の 8.2）。
// 要件 BLD-02（成果物）、BLD-03（失敗したリンクが成果物を残さない）、BLD-04（警告）、BLD-05（大きさの検査）、
// BSP-01・BSP-05（共通の部分）。
//
// 本物の Makefile を、実行のたびに新しく作る置き場所（build/test-build-*/）で動かす。SDCC 4.6.0 が要る。
// 本物の obj/・build/ の成果物は作り直さない。1 つのテストは、前のテストの成果物に頼らない。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
mkdirSync(`${root}build`, { recursive: true });
/** この実行だけの置き場所（リポジトリからの相対パス。終わりに「/」は付かない）。 */
const work = mkdtempSync(`${root}build/test-build-`).slice(root.length);
const workPath = `${root}${work}/`;

afterAll(() => {
  rmSync(workPath, { recursive: true, force: true });
});

function make(args: readonly string[]) {
  const run = spawnSync('make', ['--no-print-directory', ...args], { cwd: root, encoding: 'utf8' });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

/** 名前ごとの、途中の成果物と成果物の置き場所。 */
function place(name: string) {
  const obj = `${work}/${name}/obj`;
  const out = `${work}/${name}/out`;
  return { obj, out, dirs: [`OBJ=${obj}`, `BUILD=${out}`] as const };
}

/** 置き場所の中の、OS の成果物（lrexos.* と size.txt）。 */
function products(directory: string): string[] {
  const path = `${root}${directory}`;
  if (!existsSync(path)) {
    return [];
  }
  return readdirSync(path)
    .filter((name) => name.startsWith('lrexos.') || name === 'size.txt')
    .sort();
}

const ALL_PRODUCTS = ['lrexos.ihx', 'lrexos.map', 'lrexos.noi', 'size.txt'];

/** 置き場所に、成功したビルドを用意する（既定は OS だけ。goal に all を渡すと、アプリも作る）。 */
function built(name: string, goal: 'kernel' | 'all' = 'kernel') {
  const at = place(name);
  const run = make([...at.dirs, goal]);
  expect(run.status, run.output).toBe(0);
  expect(products(at.out)).toEqual(ALL_PRODUCTS);
  return at;
}

/** 検査のための、ソースの置き場所を作る（ファイルの名前は、置き場所からの相対パス）。 */
function sources(name: string, files: Readonly<Record<string, string>>): string {
  const directory = `${work}/src-${name}`;
  rmSync(`${root}${directory}`, { recursive: true, force: true });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(`${root}${directory}/${file}`), { recursive: true });
    writeFileSync(`${root}${directory}/${file}`, text);
  }
  return directory;
}

describe('ビルドの成果物（要件 BLD-02、BLD-03、BLD-05）', () => {
  it('成功したビルドは、イメージ・記号の一覧・マップ・大きさの報告を作る。もう一度動かしても、何もしない', () => {
    const at = built('success', 'all');
    const again = make([...at.dirs, 'all']);
    expect(again.status, again.output).toBe(0);
    expect(again.output).toContain('Nothing to be done');
  });

  it('リンクが未定義の記号で失敗したら、途中の成果物も、前のビルドの成果物も残さない。直せば、成果物がそろう', () => {
    const at = built('link-failure');
    // モジュールを 1 つ（klib）外してリンクさせる。
    // -W で、オブジェクトを「新しい」と見なさせる（同じ秒のうちに作った成果物でも、リンクし直す）
    const run = make([...at.dirs, '-W', `${at.obj}/kernel/main.rel`, 'KERNEL_C=kernel/main.c kernel/tty.c kernel/error.c', 'kernel']);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('Undefined Global');
    expect(products(at.obj)).toEqual([]); // .ihx・.noi・.map・.lk
    expect(products(at.out)).toEqual([]);
    // 失敗の後で、もう一度ビルドすれば、成果物がそろう
    const again = make([...at.dirs, 'kernel']);
    expect(again.status, again.output).toBe(0);
    expect(products(at.out)).toEqual(ALL_PRODUCTS);
  });

  it.each(['lrexos.map', 'lrexos.noi', 'lrexos.ihx'])('成果物の %s が無くなったら、作り直して、大きさの検査をやり直す（AD-22）', (name) => {
    const at = built(`missing-${name.slice(-3)}`);
    const before = readFileSync(`${root}${at.out}/${name}`, 'utf8');
    rmSync(`${root}${at.out}/${name}`);
    const run = make([...at.dirs, 'kernel']);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('--no-std-crt0'); // リンクからやり直す
    expect(run.output).toContain('tools/check-size.ts');
    expect(readFileSync(`${root}${at.out}/${name}`, 'utf8')).toBe(before);
    expect(products(at.out)).toEqual(ALL_PRODUCTS);
  });

  it('成果物の記号の一覧が書き換えられたら、リンクの出力から写し直して、大きさの検査をやり直す（AD-22）', () => {
    const at = built('changed-noi');
    const path = `${root}${at.out}/lrexos.noi`;
    const before = readFileSync(path, 'utf8');
    const changed = before.replace(/^DEF s__DATA 0xF000$/m, 'DEF s__DATA 0xF100');
    expect(changed).not.toBe(before);
    writeFileSync(path, changed);
    // -W で、書き換えたファイルを「新しい」と見なさせる（同じ秒のうちの書き換えは、make には見えない）
    const run = make([...at.dirs, '-W', `${at.out}/lrexos.noi`, 'kernel']);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('tools/check-size.ts');
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(products(at.out)).toEqual(ALL_PRODUCTS);
  });

  it('make check-size は、時刻が変わらない書き換えも見つける（必ず検査し直す。AD-22）', () => {
    const at = built('same-second');
    const path = `${root}${at.out}/lrexos.noi`;
    const stamp = statSync(`${root}${at.out}/size.txt`);
    const before = readFileSync(path, 'utf8');
    writeFileSync(path, before.replace(/^DEF s__DATA 0xF000$/m, 'DEF s__DATA 0xF100'));
    // 書き換えたファイルの時刻を、報告より古くする: make には、書き換えが見えない
    utimesSync(path, stamp.atime, new Date(stamp.mtimeMs - 5000));
    const all = make([...at.dirs, 'kernel']);
    expect(all.status, all.output).toBe(0);
    expect(all.output).toContain('Nothing to be done');
    // make check-size は、見つけて失敗し、報告を残さない
    const check = make([...at.dirs, 'check-size']);
    expect(check.status).not.toBe(0);
    expect(check.output).toContain('error: noi: s__DATA is 0xF100, but the map says 0xF000');
    expect(products(at.out)).toEqual(['lrexos.ihx', 'lrexos.map', 'lrexos.noi']);
    // 次の make は、リンクからやり直して、成果物を戻す
    const again = make([...at.dirs, 'kernel']);
    expect(again.status, again.output).toBe(0);
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(products(at.out)).toEqual(ALL_PRODUCTS);
  });

  it('マップが新しくなったら、大きさの検査をやり直す（AD-22）', () => {
    const at = built('touched-map');
    const run = make([...at.dirs, '-n', '-W', `${at.out}/lrexos.map`, 'kernel', 'check-size']);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('tools/check-size.ts');
  });

  it('大きさの検査に失敗したら、前に合格した報告も残さない。次の make も、失敗する', () => {
    const at = built('check-failure');
    // 同じ置き場所で、変数の置き場所だけを変えてリンクし直す（-W で、同じ秒のうちでもリンクし直す）
    const bad = [...at.dirs, 'OS_DATA_LOC=0xFBF0', '-W', `${at.obj}/kernel/main.rel`, 'kernel'];
    const run = make(bad);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('result: FAILED');
    expect(products(at.out)).toEqual(['lrexos.ihx', 'lrexos.map', 'lrexos.noi']);
    const again = make([...at.dirs, 'OS_DATA_LOC=0xFBF0', 'kernel']);
    expect(again.status).not.toBe(0);
    expect(again.output).toContain('result: FAILED');
  });

  it('変数がスタックの領域に入る配置は、大きさの検査で失敗する（報告のファイルを残さない）', () => {
    const at = place('bad-data');
    const run = make([...at.dirs, 'OS_DATA_LOC=0xFBF0', 'kernel']);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('error: data: area _DATA (0xFBF0-');
    expect(run.output).toContain('result: FAILED');
    expect(products(at.out)).not.toContain('size.txt');
  });

  it('コードがアプリの領域に入る配置は、大きさの検査で失敗する', () => {
    const at = place('bad-code');
    const run = make([...at.dirs, 'OS_CODE_LOC=0x9F00', 'kernel']);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('error: code: area _CODE (0x9F00-');
    expect(run.output).toContain('error: image: record 0x9F00-');
    expect(products(at.out)).not.toContain('size.txt');
  });
});

describe('共通の部分の検査（docs/architecture.md の 1.2、AD-01。要件 BSP-01、BSP-05）', () => {
  it('今のソースは、検査に通る', () => {
    const run = make(['check-common']);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('check-common: OK');
  });

  it('SDCC の拡張があると失敗する', () => {
    const run = make(['check-common', `COMMON_DIRS=${sources('extension', { 'bad.c': 'static __sfr __at(0x10) led;\n' })}`]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('bad.c:1: SDCC extension __sfr');
    expect(run.output).not.toContain('check-common: OK');
  });

  it('認めていないヘッダを include すると失敗する（引用符で書いた標準のヘッダも）', () => {
    const directory = sources('include', { 'bad.c': '#include <stdint.h>\n#include "stdio.h"\n#include <string.h>\n' });
    const run = make(['check-common', `COMMON_DIRS=${directory}`]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('bad.c:2: include not allowed in the common part: #include "stdio.h"');
    expect(run.output).toContain('bad.c:3: include not allowed in the common part: #include <string.h>');
    expect(run.output).not.toContain('bad.c:1:');
  });

  it('検査するディレクトリが無いと、合格にしない', () => {
    const run = make(['check-common', `COMMON_DIRS=${work}/no-such-directory`]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('not a directory');
    expect(run.output).not.toContain('check-common: OK');
  });
});

describe('警告の設定の検査（docs/abi-z80.md の 8.2。要件 BLD-04）', () => {
  it('今の設定は、検査に通る', () => {
    const run = make(['check-warnings']);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('check-warnings: OK');
  });

  it('OS の CFLAGS に --Werror が無いと失敗する', () => {
    const run = make(['check-warnings', 'CFLAGS=-mz80 --opt-code-size -Iinclude']);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('--Werror がありません');
  });

  it('OS のビルドに --disable-warning があると失敗する', () => {
    const run = make(['check-warnings', 'CFLAGS=-mz80 --Werror --disable-warning 85 -Iinclude']);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('--disable-warning があります');
  });

  it('OS のソースに #pragma があると失敗する（注釈をはさんだ書き方も）', () => {
    const directory = sources('pragma', { 'ok.c': 'int y;\n', 'bad.c': 'int x;\n#/**/pragma disable_warning 85\n' });
    const run = make(['check-warnings', `OS_DIRS=${directory}`]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('bad.c:2: #pragma in the source');
    expect(run.output).not.toContain('check-warnings: OK');
  });

  it('検査するディレクトリが無いと、合格にしない', () => {
    const run = make(['check-warnings', `OS_DIRS=${work}/no-such-directory`]);
    expect(run.status).not.toBe(0);
    expect(run.output).not.toContain('check-warnings: OK');
  });

  it.each([
    ['libc に --Werror が無い', 'LIBC_CFLAGS=-mz80 --opt-code-size -Ilibc/include -Iinclude', 'libc の LIBC_CFLAGS に --Werror がありません'],
    ['libc に --disable-warning がある', 'LIBC_CFLAGS=-mz80 --Werror --disable-warning 85 -Ilibc/include -Iinclude', 'libc のビルドに --disable-warning があります'],
    ['アプリに --Werror が無い', 'APP_CFLAGS=-mz80 -Ilibc/include --disable-warning 323', 'アプリの APP_CFLAGS に --Werror がありません'],
    ['アプリに 323 が無い', 'APP_CFLAGS=-mz80 --Werror -Ilibc/include', '323 の 1 つだけではありません'],
    ['アプリに 323 のほかの警告がある', 'APP_CFLAGS=-mz80 --Werror --disable-warning 323 --disable-warning 85', '323 の 1 つだけではありません'],
    ['アプリのリンクに警告を消す指定がある', 'APP_LDFLAGS=-mz80 --disable-warning 126', '323 の 1 つだけではありません'],
    ['例のファイルで消す警告が 85 でない', 'EXAMPLE_WARNINGS=--disable-warning 84', '計画 16.3 の例のファイル 1 つだけのものではありません'],
    ['85 を消すファイルが 2 つある', 'EXAMPLE_C=tests/z80/apps/example.c tests/z80/apps/abi.c', '計画 16.3 の例のファイル 1 つだけのものではありません'],
  ])('%s と失敗する', (_name, setting, message) => {
    const run = make(['check-warnings', setting]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain(message);
    expect(run.output).not.toContain('check-warnings: OK');
  });

  it('libc・アプリ・確認用のアプリのソースに #pragma があると失敗する', () => {
    const directory = sources('app-pragma', { 'app.c': 'int x;\n#pragma disable_warning 85\n' });
    const run = make(['check-warnings', `APP_DIRS=${directory}`]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('app.c:2: #pragma in the source');
    expect(run.output).not.toContain('check-warnings: OK');
  });

  it('警告の出るソースは、ビルドが失敗する（--Werror）', () => {
    // 使わない引数（warning 85）のあるファイルを、OS のモジュールとしてコンパイルさせる
    const directory = sources('warning', { 'unused.c': 'int unused_parameter(int value)\n{\n    return 1;\n}\n' });
    const at = place('warning');
    const run = make([...at.dirs, `${at.obj}/${directory}/unused.rel`]);
    expect(run.status).not.toBe(0);
    expect(run.output).toMatch(/warning 85|error 85/);
    expect(existsSync(`${root}${at.obj}/${directory}/unused.rel`)).toBe(false);
  });
});

/** 置き場所の中の、ファイルの名前（無ければ空）。 */
function names(directory: string): string[] {
  const path = `${root}${directory}`;
  return existsSync(path) ? readdirSync(path).sort() : [];
}

/** 計画 16.3 の例（argc と argv を使わないので、warning 85 が出る）。 */
const PLAN_EXAMPLE = '#include <stdio.h>\nint main(int argc, char **argv)\n{\n    puts("Hello, LrexOS!");\n    return 0;\n}\n';

describe('libc とアプリのビルド（docs/architecture.md の AD-29、docs/abi-z80.md の 8.2・8.3。要件 BLD-02〜BLD-04）', () => {
  it('make apps は、build/bin に .lrx だけを置き、リンクの出力は obj/bin に置く。もう一度動かしても、何もしない', () => {
    const at = place('apps');
    const run = make([...at.dirs, 'apps']);
    expect(run.status, run.output).toBe(0);
    expect(names(`${at.out}/bin`)).toEqual(['hello.lrx']);
    expect(names(`${at.obj}/bin`)).toEqual(['hello.ihx', 'hello.lk', 'hello.map', 'hello.noi']);
    expect(names(`${at.out}/libc`)).toEqual(['lrexos.lib']);
    const again = make([...at.dirs, 'apps']);
    expect(again.status, again.output).toBe(0);
    expect(again.output).toContain('Nothing to be done');
    // ライブラリからは、使った関数のオブジェクトだけが入る（AB-08）
    const map = readFileSync(`${root}${at.obj}/bin/hello.map`, 'utf8');
    expect(map).toContain('[ lrx_write_all.rel ]');
    expect(map).toContain('[ lrx_perror.rel ]');
    expect(map).not.toContain('[ divsint.rel ]');
    expect(map).not.toContain('[ memcpy.rel ]');
    expect(map).not.toContain('[ puts.rel ]');
  });

  it('ライブラリは、前のものを消してから作り直す（libc のソースから消した関数が、残らない）', () => {
    const at = place('libc-rebuild');
    const full = make([...at.dirs, 'libc']);
    expect(full.status, full.output).toBe(0);
    const members = (): string[] => {
      const list = spawnSync('sdar', ['-t', `${root}${at.out}/libc/lrexos.lib`], { encoding: 'utf8' });
      return list.stdout.split('\n').filter((line) => line !== '');
    };
    expect(members()).toContain('puts.rel');
    // puts.c を除いた一覧で作り直させる（-W で、残すオブジェクトを「新しい」と見なさせる）
    const subset = 'LIBC_C=libc/src/strlen.c libc/src/write.c';
    const run = make([...at.dirs, subset, '-W', `${at.obj}/libc/src/strlen.rel`, 'libc']);
    expect(run.status, run.output).toBe(0);
    expect(members()).not.toContain('puts.rel');
    expect(members()).toContain('strlen.rel');
  });

  it('アプリのリンクが未定義の記号（32 ビットの割り算）で失敗したら、.ihx・.noi・.map・.lk と、前のビルドの .lrx を残さない', () => {
    // (int)(a * b) は、SDCC が 16 ビットの掛け算（__mulint）に縮める（実測）。割り算は縮められない
    const directory = sources('div32', {
      'ok/div.c': 'int main(void)\n{\n    return 0;\n}\n',
      'bad/div.c': 'volatile long a = 300000;\nvolatile long b = 4;\nint main(void)\n{\n    return (int)(a / b);\n}\n',
    });
    const at = place('app-link-failure');
    const ok = make([...at.dirs, `APP_C=${directory}/ok/div.c`, 'apps']);
    expect(ok.status, ok.output).toBe(0);
    expect(names(`${at.out}/bin`)).toEqual(['div.lrx']);
    // make 3.81 の時刻の分解能は 1 秒で、同じ秒にできた .rel では、リンクし直さない（実測）。
    // .rel を先に作り、-W で新しいとみなさせる（無い .rel に -W を付けると、コンパイルを飛ばす）
    const badRel = `${at.obj}/${directory}/bad/div.rel`;
    const compiled = make([...at.dirs, `APP_C=${directory}/bad/div.c`, badRel]);
    expect(compiled.status, compiled.output).toBe(0);
    const bad = make([...at.dirs, `APP_C=${directory}/bad/div.c`, '-W', badRel, 'apps']);
    expect(bad.status, bad.output).not.toBe(0);
    expect(bad.output).toContain('Undefined Global');
    expect(bad.output).toContain('__divslong');
    expect(names(`${at.obj}/bin`)).toEqual([]);
    expect(names(`${at.out}/bin`)).toEqual([]); // 前に成功したビルドの div.lrx も消えた
    // 直せば、作り直す
    const again = make([...at.dirs, `APP_C=${directory}/ok/div.c`, '-W', `${at.obj}/${directory}/ok/div.rel`, 'apps']);
    expect(again.status, again.output).toBe(0);
    expect(names(`${at.out}/bin`)).toEqual(['div.lrx']);
  });

  it('アプリは warning 323（main の引数）を消してコンパイルし、ほかの警告では失敗する。warning 85 を消すのは、例のファイルだけ', () => {
    const directory = sources('test-apps-warnings', { 'example.c': PLAN_EXAMPLE, 'other.c': PLAN_EXAMPLE });
    const at = place('test-apps-warnings');
    const run = make([...at.dirs, `TEST_APP_DIR=${directory}`, '-k', 'test-apps']);
    expect(run.status).not.toBe(0);
    expect(run.output).toMatch(/other\.c:\d+: (warning|error) 85/);
    expect(run.output).not.toMatch(/example\.c:\d+: (warning|error) 85/);
    expect(run.output).not.toMatch(/: (warning|error) 323/);
    expect(names(`${at.out}/test-apps`)).toEqual(['example.lrx']);
    expect(existsSync(`${root}${at.obj}/${directory}/other.rel`)).toBe(false);
  });

  it('libc のソースは、警告を消さずにコンパイルする（警告で失敗する）', () => {
    const directory = sources('libc-warning', { 'unused.c': 'int unused_parameter(int value)\n{\n    return 1;\n}\n' });
    const at = place('libc-warning');
    const run = make([...at.dirs, `LIBC_C=${directory}/unused.c`, 'libc']);
    expect(run.status).not.toBe(0);
    expect(run.output).toMatch(/warning 85|error 85/);
    expect(names(`${at.out}/libc`)).toEqual([]);
  });
});

describe('make check の全体', () => {
  it('大きさ・共通の部分・警告の検査を行い、OK で終わる（専用の置き場所で）', () => {
    const at = place('check');
    const run = make([...at.dirs, 'check']);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('result: OK');
    expect(run.output).toContain('check-common: OK');
    expect(run.output).toContain('check-warnings: OK');
    expect(run.output.trimEnd().endsWith('check: OK')).toBe(true);
    expect(products(at.out)).toEqual(ALL_PRODUCTS);
  });
});

describe('ホストのテストの置き場所（docs/architecture.md の 5.1）', () => {
  it('BUILD に絶対パスを指定しても、テストを動かせる', () => {
    const run = make([`BUILD=${workPath}host-absolute`, 'test-host']);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('test_shell:');
    expect(run.output).toContain('test_libc:');
    expect(run.output).toContain(' 0 failures');
  });
});
