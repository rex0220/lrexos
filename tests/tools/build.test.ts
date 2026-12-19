// Makefile の決まりのテスト（docs/architecture.md の 5.1、AD-01。docs/abi-z80.md の 8.2）。
// 要件 BLD-03（失敗したリンクが成果物を残さない）、BLD-04（警告）、BLD-05（大きさの検査）、BSP-05（共通の部分）。
//
// 本物の Makefile を、別の置き場所（build/test-build/）で動かす。SDCC 4.6.0 が要る。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const work = 'build/test-build';
const workPath = `${root}${work}/`;

function make(args: readonly string[]) {
  const run = spawnSync('make', ['--no-print-directory', ...args], { cwd: root, encoding: 'utf8' });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

/** 置き場所の中の、OS の成果物（lrexos.* と size.txt）。 */
function products(directory: string): string[] {
  const path = `${workPath}${directory}`;
  if (!existsSync(path)) {
    return [];
  }
  return readdirSync(path)
    .filter((name) => name.startsWith('lrexos.') || name === 'size.txt')
    .sort();
}

/** 検査のための、ソースの置き場所を作る。 */
function sources(name: string, files: Readonly<Record<string, string>>): string {
  const directory = `${work}/src-${name}`;
  rmSync(`${root}${directory}`, { recursive: true, force: true });
  mkdirSync(`${root}${directory}`, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    writeFileSync(`${root}${directory}/${file}`, text);
  }
  return directory;
}

describe('ビルドの成果物（要件 BLD-02、BLD-03、BLD-05）', () => {
  const dirs = [`OBJ=${work}/obj`, `BUILD=${work}/out`];

  beforeAll(() => {
    rmSync(workPath, { recursive: true, force: true });
  });

  it('成功したビルドは、イメージ・記号の一覧・マップ・大きさの報告を作る', () => {
    const run = make([...dirs, 'all']);
    expect(run.status, run.output).toBe(0);
    expect(products('out')).toEqual(['lrexos.ihx', 'lrexos.map', 'lrexos.noi', 'size.txt']);
  });

  it('リンクが未定義の記号で失敗したら、途中の成果物も、前のビルドの成果物も残さない', () => {
    // 前のテストの成果物がある状態で、モジュールを 1 つ（klib）外してリンクさせる。
    // -W で、オブジェクトを「新しい」と見なさせる（同じ秒のうちに作った成果物でも、リンクし直す）
    expect(products('out')).toHaveLength(4);
    const run = make([
      ...dirs,
      '-W',
      `${work}/obj/kernel/main.rel`,
      'KERNEL_C=kernel/main.c kernel/tty.c kernel/error.c',
      'all',
    ]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('Undefined Global');
    expect(products('obj')).toEqual([]); // .ihx・.noi・.map・.lk
    expect(products('out')).toEqual([]);
  });

  it('失敗の後で、もう一度ビルドすれば、成果物がそろう', () => {
    const run = make([...dirs, 'all']);
    expect(run.status, run.output).toBe(0);
    expect(products('out')).toEqual(['lrexos.ihx', 'lrexos.map', 'lrexos.noi', 'size.txt']);
  });

  it('変数がスタックの領域に入る配置は、大きさの検査で失敗する（報告のファイルを残さない）', () => {
    const run = make([`OBJ=${work}/obj-data`, `BUILD=${work}/out-data`, 'OS_DATA_LOC=0xFBF0', 'all']);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('error: data: area _DATA (0xFBF0-');
    expect(run.output).toContain('result: FAILED');
    expect(products('out-data')).not.toContain('size.txt');
  });

  it('コードがアプリの領域に入る配置は、大きさの検査で失敗する', () => {
    const run = make([`OBJ=${work}/obj-code`, `BUILD=${work}/out-code`, 'OS_CODE_LOC=0x9F00', 'all']);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('error: code: area _CODE (0x9F00-');
    expect(run.output).toContain('error: image: record 0x9F00-');
    expect(products('out-code')).not.toContain('size.txt');
  });
});

describe('共通の部分の検査（docs/architecture.md の AD-01。要件 BSP-01、BSP-05）', () => {
  it('今のソースは、検査に通る', () => {
    const run = make(['check-common']);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('check-common: OK');
  });

  it.each([
    ['__sfr', 'static __sfr __at(0x10) led;\n'],
    ['__at', 'static volatile unsigned char __at(0xF000) flag;\n'],
    ['__naked', 'void entry(void) __naked { }\n'],
    ['__asm', 'void f(void) { __asm\n halt\n __endasm; }\n'],
  ])('SDCC の拡張 %s があると失敗する', (_name, text) => {
    const run = make(['check-common', `COMMON_DIRS=${sources('extension', { 'bad.c': text })}`]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('SDCC の拡張');
    expect(run.output).toContain('bad.c:');
  });

  it('似た名前（my__at、__attribute）は、拡張と見なさない', () => {
    const directory = sources('similar', { 'ok.c': 'int my__at; int __attribute; int x__sfr_y; int __atlas;\n' });
    expect(make(['check-common', `COMMON_DIRS=${directory}`]).status).toBe(0);
  });

  it.each([
    ['ボードのヘッダ', '#include "../boards/z80-lens/board.h"\n'],
    ['CPU の部分のヘッダ', '#include "../arch/z80/arch.h"\n'],
    ['include のパスを通したボードのヘッダ', '#include <board.h>\n'],
    ['標準ライブラリのヘッダ', '#  include <stdio.h>\n'],
    ['文字列のヘッダ', '#include <string.h>\n'],
  ])('%s を include すると失敗する', (_name, text) => {
    const run = make(['check-common', `COMMON_DIRS=${sources('include', { 'bad.c': text })}`]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('認めていないヘッダ');
    expect(run.output).toContain('bad.c:');
  });

  it('認めたヘッダ（固定幅の整数型、lrexos の共通のヘッダ、共通の部分の自分たちのヘッダ）は通る', () => {
    const directory = sources('allowed', {
      'ok.c': [
        '#include <stdint.h>',
        '#include <stddef.h>',
        '#include <lrexos/bios.h>',
        '#include <lrexos/errno.h>',
        '#include "kernel.h"',
        '#include "../kernel/kernel.h"',
        '#include "../shell/shell.h"',
        '#include "../fs/fs.h"',
        '',
      ].join('\n'),
    });
    const run = make(['check-common', `COMMON_DIRS=${directory}`]);
    expect(run.status, run.output).toBe(0);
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

  it('OS のソースに #pragma があると失敗する', () => {
    const directory = sources('pragma', { 'bad.c': '#pragma disable_warning 85\nint x;\n' });
    const run = make(['check-warnings', `OS_DIRS=${directory}`]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('#pragma があります');
  });

  it('警告の出るソースは、ビルドが失敗する（--Werror）', () => {
    // 使わない引数（warning 85）のあるファイルを、OS のモジュールとしてコンパイルさせる
    const directory = sources('warning', { 'unused.c': 'int unused_parameter(int value)\n{\n    return 1;\n}\n' });
    const run = make([`OBJ=${work}/obj-warning`, `BUILD=${work}/out-warning`, `${work}/obj-warning/${directory}/unused.rel`]);
    expect(run.status).not.toBe(0);
    expect(run.output).toMatch(/warning 85|error 85/);
    expect(existsSync(`${workPath}obj-warning/${directory}/unused.rel`)).toBe(false);
  });
});

describe('make check の全体', () => {
  it('大きさ・共通の部分・警告の検査を行い、OK で終わる', () => {
    const run = make(['check']);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('result: OK');
    expect(run.output).toContain('check-common: OK');
    expect(run.output).toContain('check-warnings: OK');
    expect(run.output.trimEnd().endsWith('check: OK')).toBe(true);
  });
});
