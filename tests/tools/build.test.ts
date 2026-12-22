// Makefile の決まりのテスト（docs/architecture.md の 5.1、AD-01、AD-22。docs/abi-z80.md の 8.2・8.4）。
// 要件 BLD-01（SDCC 4.6.0 が誤ったコードを出す for の形。AB-09）、BLD-02（成果物）、BLD-03（失敗したリンクが成果物を
// 残さない）、BLD-04（警告）、BLD-05（大きさの検査）、BSP-01・BSP-05（共通の部分）。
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

/** ディレクトリ（リポジトリからの相対パス）の下のファイルの時刻を、すべて time にする（無ければ何もしない）。 */
function stampFiles(directory: string, time: Date): void {
  if (!existsSync(`${root}${directory}`)) return;
  for (const entry of readdirSync(`${root}${directory}`, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) utimesSync(`${entry.parentPath}/${entry.name}`, time, time);
  }
}

/** 置き場所の成果物の時刻を、すべて time にする。返す値は、その時刻（ミリ秒）。 */
function stampAll(at: { obj: string; out: string }, time: Date): number {
  stampFiles(at.obj, time);
  stampFiles(at.out, time);
  return time.getTime();
}

/** 置き場所の成果物を、前の秒に作ったことにする（make の時刻は 1 秒の単位なので、同じ秒の中では、新しさが見えない）。 */
function age(at: { obj: string; out: string }): number {
  return stampAll(at, new Date(Math.floor(Date.now() / 1000) * 1000 - 2000));
}

/**
 * 置き場所の成果物を、先の時刻（60 秒後）に作ったことにする。時刻の上では、どの成果物も、ソースと一覧より新しい
 * （同じ秒の中で変えたときと同じに、時刻では変化が見えない）。make は時刻の警告を出すが、動きは変わらない。
 */
function ahead(at: { obj: string; out: string }): number {
  return stampAll(at, new Date(Math.floor(Date.now() / 1000) * 1000 + 60_000));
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
  it('成功したビルドは、イメージ・記号の一覧・マップ・大きさの報告を作る。もう一度動かしても、初期 FS のほかは作らない', () => {
    const at = built('success', 'all');
    expect(existsSync(`${root}${at.out}/rootfs.json`)).toBe(true);
    // 作ったときの入力の一覧（OS・ライブラリ・各 .lrx。AD-22・AD-29）
    expect(names(`${at.out}/inputs`)).toEqual(['bin', 'libc', 'lrexos.list']);
    const again = make([...at.dirs, 'all']);
    expect(again.status, again.output).toBe(0);
    // 初期 FS だけは、時刻に頼らず毎回作り直す（AD-30）。コンパイル・リンク・LRX の生成は動かない
    expect(again.output).toContain('tools/fs-image.ts');
    expect(again.output).not.toMatch(/sdcc|sdas|sdar|lrx-builder/);
  });

  it('リンクが未定義の記号で失敗したら、途中の成果物も、前のビルドの成果物も残さない。直せば、成果物がそろう', () => {
    const at = built('link-failure');
    // モジュールを 1 つ（klib）外してリンクさせる。時刻の上では、どの成果物も新しいままにする（-W も使わない）。
    // リンクの入力の一覧が変わったことで、リンクし直す（AD-22。6 回目の再レビュー）
    ahead(at);
    const run = make([...at.dirs, 'KERNEL_C=kernel/main.c kernel/tty.c kernel/error.c', 'kernel']);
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
    ['85 を消すファイルが例のファイルでない', 'EXAMPLE_C=tests/z80/apps/abi.c', '計画 16.3 の例（tests/z80/apps/example.c）ではありません'],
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
    const run = make([...at.dirs, `KERNEL_C=${directory}/unused.c`, `${at.obj}/${directory}/unused.rel`]);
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

/** make apps が作るアプリ（apps/ の hello とサンプルアプリ 4 本（AD-36）、commands/ の外部コマンド。名前の順） */
const APPS = ['cat', 'cp', 'grep', 'guess', 'head', 'hello', 'hexdump', 'led', 'ls', 'memo', 'mkdir', 'primes', 'rm', 'uname', 'wc'];

/** 計画 16.3 の例（argc と argv を使わないので、warning 85 が出る）。 */
const PLAN_EXAMPLE = '#include <stdio.h>\nint main(int argc, char **argv)\n{\n    puts("Hello, LrexOS!");\n    return 0;\n}\n';

describe('libc とアプリのビルド（docs/architecture.md の AD-29、docs/abi-z80.md の 8.2・8.3。要件 BLD-02〜BLD-04）', () => {
  it('make apps は、build/bin に .lrx だけを置き、リンクの出力は build/link/bin に置く。もう一度動かしても、何もしない', () => {
    const at = place('apps');
    const run = make([...at.dirs, 'apps']);
    expect(run.status, run.output).toBe(0);
    expect(names(`${at.out}/bin`)).toEqual(APPS.map((name) => `${name}.lrx`));
    expect(names(`${at.out}/link/bin`)).toEqual(
      APPS.flatMap((name) => ['ihx', 'lk', 'map', 'noi'].map((kind) => `${name}.${kind}`)),
    );
    expect(names(`${at.obj}/bin`)).toEqual([]);
    // C のオブジェクトは、用途ごとの場所に置く（libc/ はアセンブラのオブジェクト。5 回目の再レビュー Q1-M02）
    expect(names(at.obj)).toEqual(['app', 'lib', 'libc']);
    expect(names(`${at.out}/libc`)).toEqual(['lrexos.lib']);
    // 作ったときの入力の一覧は、成果物と同じ置き場所の inputs/ に置く（AD-29）
    expect(names(`${at.out}/inputs/libc`)).toEqual(['lrexos.lib.list']);
    expect(names(`${at.out}/inputs/bin`)).toEqual(APPS.map((name) => `${name}.lrx.list`));
    // もう一度動かしても、何も作らない（AD-29）
    const stamp = age(at);
    const again = make([...at.dirs, 'apps']);
    expect(again.status, again.output).toBe(0);
    expect(again.output).toContain('Nothing to be done');
    for (const name of ['libc/lrexos.lib', ...APPS.map((app) => `bin/${app}.lrx`)]) {
      expect(statSync(`${root}${at.out}/${name}`).mtimeMs, name).toBe(stamp);
    }
    // ライブラリからは、使った関数のオブジェクトだけが入る（AB-08）
    const map = readFileSync(`${root}${at.out}/link/bin/hello.map`, 'utf8');
    expect(map).toContain('[ lrx_write_all.rel ]');
    expect(map).toContain('[ lrx_perror.rel ]');
    expect(map).not.toContain('[ divsint.rel ]');
    expect(map).not.toContain('[ memcpy.rel ]');
    expect(map).not.toContain('[ puts.rel ]');
  });

  it('ライブラリと LRX は、libc の一覧が変わったら作り直す（消した関数が残らない。時刻では比べない。AD-29）', () => {
    const at = place('libc-rebuild');
    const full = make([...at.dirs, 'APP_C=apps/hello/hello.c', 'apps']);
    expect(full.status, full.output).toBe(0);
    const members = (): string[] => {
      const list = spawnSync('sdar', ['-t', `${root}${at.out}/libc/lrexos.lib`], { encoding: 'utf8' });
      return list.stdout.split('\n').filter((line) => line !== '');
    };
    expect(members()).toContain('puts.rel');
    expect(members()).toContain('lrx_perror.rel');
    // 時刻の上では、ライブラリもアプリも新しいままにする（一覧を変えたのが、ライブラリと同じ秒だった場合と同じ。
    // Codex のレビュー L3-M01、再レビュー M2-M01）。-W も使わない
    ahead(at);
    const subset = 'LIBC_C=libc/src/strlen.c libc/src/write.c';
    const run = make([...at.dirs, subset, 'libc']);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('sdar');
    expect(members()).not.toContain('puts.rel');
    expect(members()).not.toContain('lrx_perror.rel');
    expect(members()).toContain('strlen.rel');
    // 消した関数（lrx_perror）を使うアプリは、リンクし直して、失敗する（古いライブラリでの LRX が残らない）
    const app = make([...at.dirs, subset, 'APP_C=apps/hello/hello.c', 'apps']);
    expect(app.status).not.toBe(0);
    expect(app.output).toContain('Undefined Global');
    expect(names(`${at.out}/bin`)).toEqual([]);
    // 一覧を戻せば、また作り直す
    ahead(at);
    const back = make([...at.dirs, 'APP_C=apps/hello/hello.c', 'apps']);
    expect(back.status, back.output).toBe(0);
    expect(members()).toContain('lrx_perror.rel');
    expect(names(`${at.out}/bin`)).toEqual(['hello.lrx']);
    // 一覧が同じなら、作り直さない
    age(at);
    const same = make([...at.dirs, 'APP_C=apps/hello/hello.c', 'apps']);
    expect(same.output).not.toMatch(/sdar|sdcc|lrx-builder/);
  });

  it('make apps と make test-apps を別に動かしても、古いライブラリでリンクした LRX を残さない（LRX ごとの一覧。再レビュー M2-M01）', () => {
    const at = place('libc-per-lrx');
    const full = make([...at.dirs, 'APP_C=apps/hello/hello.c', 'apps', 'test-apps']);
    expect(full.status, full.output).toBe(0);
    expect(readFileSync(`${root}${at.out}/inputs/test-apps/example.lrx.list`, 'utf8')).toContain('/libc/src/puts.rel');
    // puts を除いた一覧。hello は puts を使わないが、確認用の example は使う
    const sources = readdirSync(`${root}libc/src`).filter((name) => name.endsWith('.c') && name !== 'puts.c');
    const noPuts = `LIBC_C=${sources.sort().map((name) => `libc/src/${name}`).join(' ')}`;
    ahead(at);
    const apps = make([...at.dirs, noPuts, 'APP_C=apps/hello/hello.c', 'apps']);
    expect(apps.status, apps.output).toBe(0);
    expect(apps.output).toContain('sdar');
    // ライブラリは、もう今の一覧で作ってある。時刻をそろえて、時刻の上では何も古くない形にする。example.lrx は、
    // リンクしたときの一覧と比べて、リンクし直し、失敗する
    ahead(at);
    const tests = make([...at.dirs, noPuts, 'APP_C=apps/hello/hello.c', 'test-apps']);
    expect(tests.status).not.toBe(0);
    expect(tests.output).not.toContain('sdar');
    expect(tests.output).toContain('_puts');
    expect(names(`${at.out}/test-apps`)).not.toContain('example.lrx');
  });

  describe('OBJ と BUILD を片方ずつ変えても、ほかの成果物の一覧を信用しない（2 回目の再レビュー N1-M01）', () => {
    /** 確認用のアプリ（example は puts を使う）を、OBJ・BUILD・libc の一覧を決めて作る。 */
    function testApps(obj: string, out: string, libc: string) {
      return make([`OBJ=${work}/${obj}`, `BUILD=${work}/${out}`, libc, 'APP_C=', 'test-apps']);
    }
    function membersOf(out: string): string[] {
      const list = spawnSync('sdar', ['-t', `${workPath}${out}/libc/lrexos.lib`], { encoding: 'utf8' });
      return list.stdout.split('\n').filter((line) => line !== '');
    }
    const sources = readdirSync(`${root}libc/src`).filter((name) => name.endsWith('.c'));
    const all = `LIBC_C=${sources.sort().map((name) => `libc/src/${name}`).join(' ')}`;
    const noPuts = `LIBC_C=${sources.filter((name) => name !== 'puts.c').sort().map((name) => `libc/src/${name}`).join(' ')}`;

    it('OBJ を同じにして、BUILD を A → B → A と変える', () => {
      // A は全部。B は puts を除く（example のリンクは失敗する）
      expect(testApps('sw-build/obj', 'sw-build/a', all).status).toBe(0);
      expect(testApps('sw-build/obj', 'sw-build/b', noPuts).status).not.toBe(0);
      expect(membersOf('sw-build/b')).not.toContain('puts.rel');
      // A に戻って puts を除く: A のライブラリを作り直し、example はリンクし直して失敗する
      const back = testApps('sw-build/obj', 'sw-build/a', noPuts);
      expect(back.status).not.toBe(0);
      expect(back.output).toContain('sdar');
      expect(back.output).toContain('_puts');
      expect(membersOf('sw-build/a')).not.toContain('puts.rel');
      expect(names(`${work}/sw-build/a/test-apps`)).not.toContain('example.lrx');
    });

    it('OBJ を同じにして、BUILD を A（全部）→ B（失敗）→ A（全部）と変えても、A の .lrx と記号の一覧がそろう（3 回目の再レビュー O1-M01）', () => {
      expect(testApps('sw-link/obj', 'sw-link/a', all).status).toBe(0);
      expect(testApps('sw-link/obj', 'sw-link/b', noPuts).status).not.toBe(0);
      const back = testApps('sw-link/obj', 'sw-link/a', all);
      expect(back.status, back.output).toBe(0);
      expect(names(`${work}/sw-link/a/test-apps`)).toEqual(['abi.lrx', 'arith.lrx', 'example.lrx', 'fileop.lrx']);
      expect(names(`${work}/sw-link/a/link/test-apps`).filter((name) => name.endsWith('.noi'))).toEqual(
        ['abi.noi', 'arith.noi', 'example.noi', 'fileop.noi'],
      );
      // 記号の一覧が無ければ、リンクし直す
      rmSync(`${workPath}sw-link/a/link/test-apps/example.noi`);
      const relink = testApps('sw-link/obj', 'sw-link/a', all);
      expect(relink.status, relink.output).toBe(0);
      expect(relink.output).toContain('example.ihx');
      expect(existsSync(`${workPath}sw-link/a/link/test-apps/example.noi`)).toBe(true);
    });

    it('BUILD を同じにして、OBJ を X → Y → X と変える', () => {
      // X で puts を除く（example は失敗）。Y で全部（ライブラリは Y のオブジェクトで、puts を含む）
      expect(testApps('sw-obj/x', 'sw-obj/out', noPuts).status).not.toBe(0);
      expect(testApps('sw-obj/y', 'sw-obj/out', all).status).toBe(0);
      expect(membersOf('sw-obj/out')).toContain('puts.rel');
      expect(names(`${work}/sw-obj/out/test-apps`)).toContain('example.lrx');
      // X に戻って puts を除く: ライブラリを X のオブジェクトで作り直し、example はリンクし直して失敗する
      const back = testApps('sw-obj/x', 'sw-obj/out', noPuts);
      expect(back.status).not.toBe(0);
      expect(back.output).toContain('sdar');
      expect(back.output).toContain('_puts');
      expect(membersOf('sw-obj/out')).not.toContain('puts.rel');
      expect(names(`${work}/sw-obj/out/test-apps`)).not.toContain('example.lrx');
    });
  });

  it('make -n・make -q は、一覧を書き換えず、作り直すかどうかを正しく答える（再レビュー M2-m01）', () => {
    const at = place('libc-dry');
    const first = make([...at.dirs, 'APP_C=apps/hello/hello.c', 'apps']);
    expect(first.status, first.output).toBe(0);
    const lists = [`${root}${at.out}/inputs/libc/lrexos.lib.list`, `${root}${at.out}/inputs/bin/hello.lrx.list`];
    const before = lists.map((path) => readFileSync(path, 'utf8'));
    const stamp = ahead(at);
    const subset = 'LIBC_C=libc/src/strlen.c libc/src/write.c';
    // 一覧が同じ: 作るものが無い
    expect(make([...at.dirs, 'APP_C=apps/hello/hello.c', '-q', 'apps']).status).toBe(0);
    expect(make([...at.dirs, 'APP_C=apps/hello/hello.c', '-n', 'apps']).output).toContain('Nothing to be done');
    // 一覧が違う: ライブラリとアプリを作り直す、と答える
    expect(make([...at.dirs, subset, 'APP_C=apps/hello/hello.c', '-q', 'apps']).status).toBe(1);
    const plan = make([...at.dirs, subset, 'APP_C=apps/hello/hello.c', '-n', 'apps']);
    expect(plan.output).toContain('sdar');
    expect(plan.output).toContain('tools/lrx-builder.ts');
    // どの場合も、一覧のファイルの中身と時刻は変わらない
    lists.forEach((path, index) => {
      expect(readFileSync(path, 'utf8'), path).toBe(before[index]);
      expect(statSync(path).mtimeMs, path).toBe(stamp);
    });
  });

  it('LRX は、lrx-builder と、それが使う check-size.ts（Intel HEX の読み方）の両方に依存する（Codex のレビュー L3-M02）', () => {
    const at = place('tool-deps');
    const first = make([...at.dirs, 'APP_C=apps/hello/hello.c', 'apps']);
    expect(first.status, first.output).toBe(0);
    const none = make([...at.dirs, 'APP_C=apps/hello/hello.c', '-n', 'apps']);
    expect(none.output).not.toContain('tools/lrx-builder.ts');
    for (const tool of ['tools/lrx-builder.ts', 'tools/check-size.ts']) {
      const run = make([...at.dirs, 'APP_C=apps/hello/hello.c', '-n', '-W', tool, 'apps']);
      expect(run.status, run.output).toBe(0);
      expect(run.output, tool).toContain('tools/lrx-builder.ts');
    }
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
    // 同じ名前の別のソースに変える。.rel を先に作り、時刻をそろえて、時刻の上では div.lrx が古くない形にする。
    // -W を使わずに、入力の一覧（オブジェクトのパス）が変わったことで、リンクし直す（4 回目の再レビュー P1-M01）
    const badRel = `${at.obj}/app/${directory}/bad/div.rel`;
    const compiled = make([...at.dirs, `APP_C=${directory}/bad/div.c`, badRel]);
    expect(compiled.status, compiled.output).toBe(0);
    ahead(at);
    const bad = make([...at.dirs, `APP_C=${directory}/bad/div.c`, 'apps']);
    expect(bad.status, bad.output).not.toBe(0);
    expect(bad.output).toContain('Undefined Global');
    expect(bad.output).toContain('__divslong');
    expect(names(`${at.out}/link/bin`)).toEqual([]); // リンクの出力も残さない（BLD-03）
    expect(names(`${at.out}/bin`)).toEqual([]); // 前に成功したビルドの div.lrx も消えた
    // 直せば、作り直す（ok/div.rel は、時刻の上では新しくないが、入力の一覧が変わる）
    ahead(at);
    const again = make([...at.dirs, `APP_C=${directory}/ok/div.c`, 'apps']);
    expect(again.status, again.output).toBe(0);
    expect(names(`${at.out}/bin`)).toEqual(['div.lrx']);
  });

  it('TEST_APP_DIR を、同じ名前のアプリのある別の場所に変えても、時刻によらずリンクし直す（4 回目の再レビュー P1-M01）', () => {
    const directory = sources('test-app-dir-switch', {
      'ok/x.c': 'int main(void)\n{\n    return 0;\n}\n',
      'bad/x.c': 'volatile long a = 300000;\nvolatile long b = 4;\nint main(void)\n{\n    return (int)(a / b);\n}\n',
    });
    const at = place('test-app-dir-switch');
    const ok = make([...at.dirs, 'APP_C=', `TEST_APP_DIR=${directory}/ok`, 'test-apps']);
    expect(ok.status, ok.output).toBe(0);
    expect(names(`${at.out}/test-apps`)).toEqual(['x.lrx']);
    const badRel = `${at.obj}/test-app/${directory}/bad/x.rel`;
    expect(make([...at.dirs, 'APP_C=', `TEST_APP_DIR=${directory}/bad`, badRel]).status).toBe(0);
    ahead(at);
    const bad = make([...at.dirs, 'APP_C=', `TEST_APP_DIR=${directory}/bad`, 'test-apps']);
    expect(bad.status).not.toBe(0);
    expect(bad.output).toContain('__divslong');
    expect(names(`${at.out}/test-apps`)).toEqual([]);
  });

  it('同じソースを別の用途に使っても、ほかの用途の設定で作ったオブジェクトを使わない（5 回目の再レビュー Q1-M02）', () => {
    const directory = sources('purpose-switch', { 'example.c': PLAN_EXAMPLE });
    const at = place('purpose-switch');
    // 確認用のアプリ（例のファイル）としては、warning 85 を消して作れる
    const tests = make([...at.dirs, 'APP_C=', `TEST_APP_DIR=${directory}`, 'test-apps']);
    expect(tests.status, tests.output).toBe(0);
    expect(names(`${at.out}/test-apps`)).toEqual(['example.lrx']);
    // 同じソースを、ふつうのアプリにする。時刻の上では、確認用のオブジェクトが新しい。ふつうのアプリの設定で
    // コンパイルし直し、warning 85 で失敗する
    ahead(at);
    const apps = make([...at.dirs, `APP_C=${directory}/example.c`, `TEST_APP_DIR=${directory}`, 'apps']);
    expect(apps.status).not.toBe(0);
    expect(apps.output).toMatch(/example\.c:\d+: (warning|error) 85/);
    expect(names(`${at.out}/bin`)).toEqual([]);
    // 1 回の make で両方の用途に使っても、規則がぶつからない
    const both = make([...at.dirs, `APP_C=${directory}/example.c`, `TEST_APP_DIR=${directory}`, '-k', 'apps', 'test-apps']);
    expect(both.status).not.toBe(0);
    expect(both.output).not.toMatch(/overriding|ignoring old/);
    expect(names(`${at.out}/bin`)).toEqual([]);
    expect(names(`${at.out}/test-apps`)).toEqual(['example.lrx']);
  });

  it('ライブラリに入れる順は、LIBC_C の書き順によらない。重なりは 1 つにする（5 回目の再レビュー Q1-M04）', () => {
    const all = readdirSync(`${root}libc/src`).filter((name) => name.endsWith('.c')).sort().map((name) => `libc/src/${name}`);
    const reversed = `LIBC_C=${[...all].reverse().join(' ')} ${all[0]}`;
    const members = (at: { out: string }): string[] => {
      const list = spawnSync('sdar', ['-t', `${root}${at.out}/libc/lrexos.lib`], { encoding: 'utf8' });
      return list.stdout.split('\n').filter((line) => line !== '');
    };
    const a = place('libc-order-a');
    const b = place('libc-order-b');
    const first = make([...a.dirs, 'libc']);
    expect(first.status, first.output).toBe(0);
    const other = make([...b.dirs, reversed, 'libc']);
    expect(other.status, other.output).toBe(0);
    // 新しく作ったライブラリは、書き順を変えても、同じ順（作り直したものと、そのまま使うものが同じ）
    expect(members(b)).toEqual(members(a));
    expect(members(a).filter((name) => name === 'strlen.rel')).toHaveLength(1);
    // 書き順だけを変えても、作り直さない
    ahead(a);
    expect(make([...a.dirs, reversed, '-q', 'libc']).status).toBe(0);
  });

  it('リンクの出力（.ihx・.noi・.map・.lk）のどれかが無ければ、リンクし直す（5 回目の再レビュー Q1-m01）', () => {
    const at = place('link-outputs');
    const first = make([...at.dirs, 'APP_C=apps/hello/hello.c', 'apps']);
    expect(first.status, first.output).toBe(0);
    for (const kind of ['ihx', 'noi', 'map', 'lk']) {
      ahead(at);
      rmSync(`${root}${at.out}/link/bin/hello.${kind}`);
      expect(make([...at.dirs, 'APP_C=apps/hello/hello.c', '-q', 'apps']).status, kind).toBe(1);
      const run = make([...at.dirs, 'APP_C=apps/hello/hello.c', 'apps']);
      expect(run.status, run.output).toBe(0);
      expect(run.output, kind).toContain('tools/lrx-builder.ts');
      expect(names(`${at.out}/link/bin`), kind).toEqual(['hello.ihx', 'hello.lk', 'hello.map', 'hello.noi']);
    }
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
    expect(existsSync(`${root}${at.obj}/test-app/${directory}/other.rel`)).toBe(false);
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

describe('作り直しの判定の範囲（docs/architecture.md の AD-22・AD-29。6 回目の再レビュー）', () => {
  it('C のソースのディレクトリの下のヘッダを書き換えたら、libc とアプリのオブジェクトを作り直す（R1-M01）', () => {
    const directory = sources('local-headers', {
      'lib/extra.c': '#include "extra.h"\nint extra_value(void)\n{\n    return EXTRA_VALUE;\n}\n',
      'lib/extra.h': '#define EXTRA_VALUE 1\n',
      'app/app.c': '#include "inner/app.h"\nint main(void)\n{\n    return APP_VALUE;\n}\n',
      'app/inner/app.h': '#define APP_VALUE 0\n',
    });
    const at = place('local-headers');
    const args = [...at.dirs, `LIBC_C=${directory}/lib/extra.c`, `APP_C=${directory}/app/app.c`];
    const first = make([...args, 'apps']);
    expect(first.status, first.output).toBe(0);
    for (const [header, source] of [
      ['lib/extra.h', 'lib/extra.c'],
      ['app/inner/app.h', 'app/app.c'],
    ] as const) {
      // ソースと成果物を前の秒に作ったことにして、ヘッダだけを新しくする
      stampFiles(directory, new Date(Math.floor(Date.now() / 1000) * 1000 - 10_000));
      age(at);
      writeFileSync(`${root}${directory}/${header}`, readFileSync(`${root}${directory}/${header}`, 'utf8'));
      expect(make([...args, '-q', 'apps']).status, header).toBe(1);
      const run = make([...args, 'apps']);
      expect(run.status, run.output).toBe(0);
      expect(run.output, header).toContain(`-c ${directory}/${source}`);
    }
  });

  it('一覧に挙げたソースが無ければ、古いオブジェクトが残っていても失敗する（OS の C とアセンブラ、crt0。R1-M02）', () => {
    const directory = sources('missing-source', {
      'extra.c': 'int extra_function(void)\n{\n    return 0;\n}\n',
      'extra_asm.s': '\t.module\textra_asm\n\t.area\t_CODE\nextra_label::\n\tret\n',
      'crt0.s': readFileSync(`${root}libc/arch/z80/crt0.s`, 'utf8'),
    });
    const os = place('missing-source-os');
    const osArgs = [
      ...os.dirs,
      `FS_C=fs/path.c ${directory}/extra.c`,
      `BOARD_ASM=boards/z80-lens/hostfs_xfer.s ${directory}/extra_asm.s`,
      'kernel',
    ];
    const first = make(osArgs);
    expect(first.status, first.output).toBe(0);
    for (const file of ['extra.c', 'extra_asm.s']) {
      const text = readFileSync(`${root}${directory}/${file}`, 'utf8');
      rmSync(`${root}${directory}/${file}`);
      ahead(os);
      const run = make(osArgs);
      expect(run.status, file).not.toBe(0);
      expect(run.output).toContain('No rule to make target');
      expect(run.output).toContain(`${directory}/${file}`);
      writeFileSync(`${root}${directory}/${file}`, text);
    }
    // crt0（ライブラリに入れず、リンクの先頭に直接渡す）も同じ。LIBC_CRT0 だけを変えても、libc/arch/z80/crt0.s を
    // ライブラリに入れない（7 回目の再レビュー S1-M01）
    const app = place('missing-source-crt0');
    const appArgs = [...app.dirs, `LIBC_CRT0=${directory}/crt0.s`, 'APP_C=apps/hello/hello.c', 'apps'];
    const linked = make(appArgs);
    expect(linked.status, linked.output).toBe(0);
    const members = spawnSync('sdar', ['-t', `${root}${app.out}/libc/lrexos.lib`], { encoding: 'utf8' }).stdout;
    expect(members).toContain('mulint.rel');
    expect(members).not.toContain('crt0.rel');
    rmSync(`${root}${directory}/crt0.s`);
    ahead(app);
    const run = make(appArgs);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('No rule to make target');
    expect(run.output).toContain(`${directory}/crt0.s`);
  });

  it('同じアセンブラのソースを OS と libc の両方に使っても、1 つのオブジェクトに 2 つの規則が当たらない（S1-m01）', () => {
    const at = place('shared-asm');
    for (const args of [
      ['LIBC_ASM=arch/z80/helpers.s', 'libc'],
      ['BOARD_ASM=boards/z80-lens/hostfs_xfer.s libc/arch/z80/mulint.s', 'kernel'],
    ]) {
      const run = make([...at.dirs, '-n', ...args]);
      expect(run.status, run.output).toBe(0);
      expect(run.output, args[0]).not.toMatch(/overriding|ignoring old/);
    }
  });

  it('OS は、ソースの並びだけを変えても、リンクし直す（並びが領域の並びを決める。一覧は並びも含めて比べる。AD-22）', () => {
    const at = built('os-order');
    const dump = spawnSync('make', ['--no-print-directory', '-pn', ...at.dirs, 'kernel'], { cwd: root, encoding: 'utf8' });
    const board = /^BOARD_C := (.*)$/m.exec(dump.stdout)?.[1]?.split(' ') ?? [];
    expect(board.length).toBeGreaterThan(1);
    ahead(at);
    expect(make([...at.dirs, '-q', 'kernel']).status).toBe(0);
    expect(make([...at.dirs, `BOARD_C=${[...board].reverse().join(' ')}`, '-q', 'kernel']).status).toBe(1);
  });

  it('ホストのテストも、組み立てたときの入力の一覧が変わったら、時刻によらず組み立て直す（R1-M03）', () => {
    const at = place('host-lists');
    const libc = `${at.out}/host/test_libc`;
    const error = `${at.out}/host/test_error`;
    const first = make([...at.dirs, libc, error]);
    expect(first.status, first.output).toBe(0);
    expect(names(`${at.out}/inputs/host`)).toEqual(['test_error.list', 'test_libc.list']);
    ahead(at);
    expect(make([...at.dirs, '-q', libc, error]).status).toBe(0);
    // libc の一覧を減らすと、test_libc を組み立て直し、足りない関数で失敗する。失敗の後も、古いものを使わない
    const subset = 'LIBC_C=libc/src/strlen.c';
    expect(make([...at.dirs, subset, '-q', libc]).status).toBe(1);
    const run = make([...at.dirs, subset, libc]);
    expect(run.status).not.toBe(0);
    expect(make([...at.dirs, subset, '-q', libc]).status).toBe(1);
    // ほかのテストも、ソースの一覧で比べる
    expect(make([...at.dirs, 'HOST_SRC_error=kernel/error.c kernel/klib.c', '-q', error]).status).toBe(1);
    // 戻せば、組み立て直して通る
    const back = make([...at.dirs, libc, error]);
    expect(back.status, back.output).toBe(0);
    ahead(at); // 前の ahead で、オブジェクトが組み立て直したものより新しく見えるので、そろえ直す
    expect(make([...at.dirs, '-q', libc, error]).status).toBe(0);
  });
});

describe('初期 FS（docs/architecture.md の AD-30。要件 FS-08、CMD-04）', () => {
  it('アプリが 1 つも無くても、まだ無い置き場所に、骨組みだけの初期 FS を作る（Codex のレビュー L4-m02）', () => {
    const at = place('rootfs-empty');
    const run = make([...at.dirs, 'APP_C=', 'rootfs']);
    expect(run.status, run.output).toBe(0);
    const image = JSON.parse(readFileSync(`${root}${at.out}/rootfs.json`, 'utf8')) as { entries: { path: string }[] };
    expect(image.entries.map((entry) => entry.path)).toEqual(['/bin', '/dev', '/etc', '/home', '/home/readme.txt', '/tmp']);
  });

  it('make rootfs は、rootfs/ と APP_C のアプリから作る。build/bin の古い .lrx は入れない', () => {
    const at = place('rootfs');
    const all = make([...at.dirs, 'apps']);
    expect(all.status, all.output).toBe(0);
    // hello だけにして作り直す（ほかの .lrx は build/bin に残っている）
    const run = make([...at.dirs, 'APP_C=apps/hello/hello.c', 'rootfs']);
    expect(run.status, run.output).toBe(0);
    const image = JSON.parse(readFileSync(`${root}${at.out}/rootfs.json`, 'utf8')) as { entries: { path: string }[] };
    expect(image.entries.map((entry) => entry.path)).toEqual(['/bin', '/bin/hello', '/dev', '/etc', '/home', '/home/readme.txt', '/tmp']);
    expect(names(`${at.out}/bin`)).toEqual(APPS.map((name) => `${name}.lrx`));
  });

  it('rootfs のディレクトリで消したファイルは、時刻によらず、次の make rootfs で消える', () => {
    const directory = sources('rootfs-delete', { 'home/a.txt': 'a\n', 'home/b.txt': 'b\n' });
    const at = place('rootfs-delete');
    const paths = (): string[] =>
      (JSON.parse(readFileSync(`${root}${at.out}/rootfs.json`, 'utf8')) as { entries: { path: string }[] }).entries.map((entry) => entry.path);
    const first = make([...at.dirs, `ROOTFS_DIR=${directory}`, 'rootfs']);
    expect(first.status, first.output).toBe(0);
    expect(paths()).toContain('/home/b.txt');
    rmSync(`${root}${directory}/home/b.txt`);
    const again = make([...at.dirs, `ROOTFS_DIR=${directory}`, 'rootfs']);
    expect(again.status, again.output).toBe(0);
    expect(paths()).toContain('/home/a.txt');
    expect(paths()).not.toContain('/home/b.txt');
  });

  it('検査に失敗したら、make は失敗し、前の rootfs.json を残さない', () => {
    const good = sources('rootfs-good', { 'home/a.txt': 'a\n' });
    const bad = sources('rootfs-bad', { 'dev/x': 'x' });
    const at = place('rootfs-failure');
    const first = make([...at.dirs, `ROOTFS_DIR=${good}`, 'rootfs']);
    expect(first.status, first.output).toBe(0);
    const run = make([...at.dirs, `ROOTFS_DIR=${bad}`, 'rootfs']);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('/dev must not come from the rootfs directory');
    expect(existsSync(`${root}${at.out}/rootfs.json`)).toBe(false);
  });
});

describe('SDCC 4.6.0 が誤ったコードを出す for の形の検査（docs/abi-z80.md の 8.4 の AB-09。要件 BLD-01）', () => {
  /** wc の幅をそろえるループに置いていた形（7 桁の数で、アプリのスタックを壊した）。 */
  const PADDING = 'void pad(char *next, int size) {\n  int pad;\n  for (pad = size; pad < 7; pad++) *next++ = 0x20;\n}\n';

  it('今のソースは、検査に通る', () => {
    const run = make(['check-loops']);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('check-loops: OK');
  });

  it.each([
    ['OS', 'OS_DIRS'],
    ['libc・アプリ・確認用のアプリ', 'APP_DIRS'],
  ])('%s のソースにその形があると失敗する', (name, variable) => {
    const directory = sources(`loop-${variable}`, { 'ok.c': 'int y;\n', 'bad.c': PADDING });
    const run = make(['check-loops', `${variable}=${directory}`]);
    expect(run.status, name).not.toBe(0);
    expect(run.output).toContain('bad.c:3: for loop that SDCC 4.6.0 may compile without its first test: pad');
    expect(run.output).not.toContain('check-loops: OK');
  });

  it('検査するディレクトリが無いと、合格にしない', () => {
    const run = make(['check-loops', `APP_DIRS=${work}/no-such-directory`]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('not a directory');
    expect(run.output).not.toContain('check-loops: OK');
  });

  it('make check は、この検査が失敗すると失敗する', () => {
    const at = place('check-loops');
    const run = make([...at.dirs, `OS_DIRS=${sources('loop-check', { 'bad.c': PADDING })}`, 'check']);
    expect(run.status).not.toBe(0);
    expect(run.output).not.toContain('check-loops: OK');
    expect(run.output.trimEnd().endsWith('check: OK')).toBe(false);
  });
});

describe('make check の全体', () => {
  it('大きさ・共通の部分・警告・for の形の検査を行い、OK で終わる（専用の置き場所で）', () => {
    const at = place('check');
    const run = make([...at.dirs, 'check']);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('result: OK');
    expect(run.output).toContain('check-common: OK');
    expect(run.output).toContain('check-warnings: OK');
    expect(run.output).toContain('check-loops: OK');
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

  it('make test-host-san は、ホストのどの組み立てにも ASan と UBSan を付け、置き場所を分ける（AD-39）', () => {
    const run = make([`BUILD=${workPath}host-san`, '-n', 'test-host-san']);
    expect(run.status, run.output).toBe(0);
    const compiles = run.output.split('\n').filter((line) => line.includes('-std=c99') && line.includes(' -o ')); // 中で呼ぶ make の行を除く
    expect(compiles.length).toBeGreaterThan(8);
    for (const line of compiles) {
      expect(line).toContain('-fsanitize=address,undefined -fno-sanitize-recover=all');
      expect(line).toMatch(/ -o \S*host-san\/san\/host\//);
    }
    expect(compiles.filter((line) => line.includes('tests/host/test_')).length).toBe(10);
  });
});
