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

/** 置き場所に、成功したビルドを用意する。 */
function built(name: string) {
  const at = place(name);
  const run = make([...at.dirs, 'all']);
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
    const at = built('success');
    const again = make([...at.dirs, 'all']);
    expect(again.status, again.output).toBe(0);
    expect(again.output).toContain('Nothing to be done');
  });

  it('リンクが未定義の記号で失敗したら、途中の成果物も、前のビルドの成果物も残さない。直せば、成果物がそろう', () => {
    const at = built('link-failure');
    // モジュールを 1 つ（klib）外してリンクさせる。
    // -W で、オブジェクトを「新しい」と見なさせる（同じ秒のうちに作った成果物でも、リンクし直す）
    const run = make([...at.dirs, '-W', `${at.obj}/kernel/main.rel`, 'KERNEL_C=kernel/main.c kernel/tty.c kernel/error.c', 'all']);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('Undefined Global');
    expect(products(at.obj)).toEqual([]); // .ihx・.noi・.map・.lk
    expect(products(at.out)).toEqual([]);
    // 失敗の後で、もう一度ビルドすれば、成果物がそろう
    const again = make([...at.dirs, 'all']);
    expect(again.status, again.output).toBe(0);
    expect(products(at.out)).toEqual(ALL_PRODUCTS);
  });

  it.each(['lrexos.map', 'lrexos.noi', 'lrexos.ihx'])('成果物の %s が無くなったら、作り直して、大きさの検査をやり直す（AD-22）', (name) => {
    const at = built(`missing-${name.slice(-3)}`);
    const before = readFileSync(`${root}${at.out}/${name}`, 'utf8');
    rmSync(`${root}${at.out}/${name}`);
    const run = make([...at.dirs, 'all']);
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
    const run = make([...at.dirs, '-W', `${at.out}/lrexos.noi`, 'all']);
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
    const all = make([...at.dirs, 'all']);
    expect(all.status, all.output).toBe(0);
    expect(all.output).toContain('Nothing to be done');
    // make check-size は、見つけて失敗し、報告を残さない
    const check = make([...at.dirs, 'check-size']);
    expect(check.status).not.toBe(0);
    expect(check.output).toContain('error: noi: s__DATA is 0xF100, but the map says 0xF000');
    expect(products(at.out)).toEqual(['lrexos.ihx', 'lrexos.map', 'lrexos.noi']);
    // 次の make は、リンクからやり直して、成果物を戻す
    const again = make([...at.dirs, 'all']);
    expect(again.status, again.output).toBe(0);
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(products(at.out)).toEqual(ALL_PRODUCTS);
  });

  it('マップが新しくなったら、大きさの検査をやり直す（AD-22）', () => {
    const at = built('touched-map');
    const run = make([...at.dirs, '-n', '-W', `${at.out}/lrexos.map`, 'all', 'check-size']);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('tools/check-size.ts');
  });

  it('大きさの検査に失敗したら、前に合格した報告も残さない。次の make も、失敗する', () => {
    const at = built('check-failure');
    // 同じ置き場所で、変数の置き場所だけを変えてリンクし直す（-W で、同じ秒のうちでもリンクし直す）
    const bad = [...at.dirs, 'OS_DATA_LOC=0xFBF0', '-W', `${at.obj}/kernel/main.rel`, 'all'];
    const run = make(bad);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('result: FAILED');
    expect(products(at.out)).toEqual(['lrexos.ihx', 'lrexos.map', 'lrexos.noi']);
    const again = make([...at.dirs, 'OS_DATA_LOC=0xFBF0', 'all']);
    expect(again.status).not.toBe(0);
    expect(again.output).toContain('result: FAILED');
  });

  it('変数がスタックの領域に入る配置は、大きさの検査で失敗する（報告のファイルを残さない）', () => {
    const at = place('bad-data');
    const run = make([...at.dirs, 'OS_DATA_LOC=0xFBF0', 'all']);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('error: data: area _DATA (0xFBF0-');
    expect(run.output).toContain('result: FAILED');
    expect(products(at.out)).not.toContain('size.txt');
  });

  it('コードがアプリの領域に入る配置は、大きさの検査で失敗する', () => {
    const at = place('bad-code');
    const run = make([...at.dirs, 'OS_CODE_LOC=0x9F00', 'all']);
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
    expect(run.output).toContain('bad.c:2: #pragma in the OS source');
    expect(run.output).not.toContain('check-warnings: OK');
  });

  it('検査するディレクトリが無いと、合格にしない', () => {
    const run = make(['check-warnings', `OS_DIRS=${work}/no-such-directory`]);
    expect(run.status).not.toBe(0);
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
    expect(run.output).toContain(' 0 failures');
  });
});
