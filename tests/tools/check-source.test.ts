// tools/check-source.ts のテスト（docs/architecture.md の 1.2、5.1、AD-01。docs/abi-z80.md の 8.2・8.4）。
// 要件 BSP-01・BSP-05（共通の部分は、SDCC の拡張と、認めていないヘッダを使わない）、BLD-04（警告を消す指定を持たない）、
// BLD-01（SDCC 4.6.0 が誤ったコードを出す for の形を書かない。docs/abi-z80.md の AB-09）。
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { checkCommonText, checkDirectories, checkLoopText, checkPragmaText, logicalLines, scanSource } from '../../tools/check-source.ts';

/** 「\\」と空白で終わる行の、違反の文。 */
const SPACED = 'backslash followed by white space at the end of a line (SDCC joins the next line; remove the white space)';

/** 「"名前"」の include は、kernel.h だけがある、という場所での検査。 */
const common = (source: string) => checkCommonText(source, (name) => name === 'kernel.h').map((finding) => `${finding.line}: ${finding.message}`);
const pragma = (source: string) => checkPragmaText(source).map((finding) => `${finding.line}: ${finding.message}`);
const loop = (source: string) => checkLoopText(source).map((finding) => `${finding.line}: ${finding.message}`);

/** AB-09 の形の、違反の文。 */
const AB09 = (name: string) =>
  `for loop that SDCC 4.6.0 may compile without its first test: ${name} does not start from a number constant and is not used in the body (write it as a while loop) (AB-09)`;
const UNREADABLE = 'for statement that the check cannot read (AB-09)';
/** 関数の中に置いた 1 つの文（for は 2 行目）。 */
const inBody = (statement: string) => `void f(char *next, int size, int width, int ok) {\n  ${statement}\n}\n`;

describe('論理行（行の継続・注釈・文字列）', () => {
  it('行の継続をつなぎ、始まりの行の番号を持つ', () => {
    const lines = logicalLines('int a;\n#define X \\\n  1\nint b;\n');
    expect(lines.map((line) => [line.line, line.code])).toEqual([
      [1, 'int a;'],
      [2, '#define X   1'],
      [4, 'int b;'],
    ]);
  });

  it('ブロックの注釈は、行をまたいでも空白 1 つ。行の注釈は、行の終わりまで', () => {
    const lines = logicalLines('a /* x\n y */ b // c\nd\n');
    expect(lines.map((line) => [line.line, line.code])).toEqual([
      [1, 'a   b '],
      [3, 'd'],
    ]);
  });

  it('文字列と文字の定数の中の注釈の記号は、注釈にしない。bare は、定数の中身を持たない', () => {
    const [line] = logicalLines('s = "/* __at */"; c = \'"\'; t = "a\\"b//";\n');
    expect(line?.code).toBe('s = "/* __at */"; c = \'"\'; t = "a\\"b//";');
    expect(line?.bare).toBe('s = ""; c = \'\'; t = "";');
  });

  it('行の継続を先に取り除く: 継続で分けて書いた注釈の記号も、注釈になる', () => {
    // 「/」「\」改行「*」は、つなぐと「/*」
    expect(logicalLines('/\\\n**/int a;\n').map((line) => [line.line, line.code])).toEqual([[1, ' int a;']]);
    // 注釈の終わりを分けて書く: 「*」「\」改行「/」
    expect(logicalLines('/* x *\\\n/\nint b;\n').map((line) => [line.line, line.code])).toEqual([
      [1, ' '],
      [3, 'int b;'],
    ]);
    // 「/」「\」改行「/」は、つなぐと行の注釈
    expect(logicalLines('a /\\\n/ b\nc\n').map((line) => [line.line, line.code])).toEqual([
      [1, 'a '],
      [3, 'c'],
    ]);
    // 行の注釈の終わりの継続は、次の行も注釈にする
    expect(logicalLines('// x \\\nstill comment\nd\n').map((line) => [line.line, line.code])).toEqual([
      [1, ''],
      [3, 'd'],
    ]);
  });

  it('「\\」と改行の間に空白がある行も、SDCC の前処理と同じにつなぎ、その行を別に知らせる', () => {
    for (const blanks of [' ', '  ', '\t', '\f', '\v', '\0', ' \t\f\v', ' \0\t']) {
      const scanned = scanSource(`#define X \\${blanks}\n  1\nint b;\n`);
      expect(scanned.lines.map((line) => [line.line, line.code]), JSON.stringify(blanks)).toEqual([
        [1, '#define X   1'],
        [3, 'int b;'],
      ]);
      expect(scanned.spacedContinuations, JSON.stringify(blanks)).toEqual([1]);
    }
    // 改行が CR LF でも、3 文字表記の「??/」でも同じ
    expect(scanSource('a \\ \r\nb\r\n').spacedContinuations).toEqual([1]);
    expect(scanSource('a ??/ \nb\n').spacedContinuations).toEqual([1]);
    // 空白の無い継続と、行の途中の「\\」は、知らせない
    expect(scanSource("a \\\nb\nc = '\\ ';\n").spacedContinuations).toEqual([]);
  });

  it('#include の後ろの <…> は、ヘッダの名前として読む（中の注釈の記号で、後ろの行を隠さない）', () => {
    const lines = logicalLines('#include <lrexos/*x.h>\nint a;\n/* */\n# include <a//b.h> // c\nint b;\n');
    expect(lines.map((line) => [line.line, line.code])).toEqual([
      [1, '#include <lrexos/*x.h>'],
      [2, 'int a;'],
      [3, ' '],
      [4, '# include <a//b.h> '],
      [5, 'int b;'],
    ]);
    // include でない行の「<」は、ただの記号（注釈は、注釈として読む）
    expect(logicalLines('if (a </* c */ b) {\n').map((line) => line.code)).toEqual(['if (a <  b) {']);
    // 閉じていないヘッダの名前は、行の終わりで終わる
    expect(logicalLines('#include <abc\nint /* c */ d;\n').map((line) => line.code)).toEqual(['#include <abc', 'int   d;']);
  });

  it.each(['#include', '#include_next', '#import', '%:include'])('%s: 同じ行に「>」が無ければ、「<」はただの記号（注釈は、注釈として読む）', (name) => {
    // SDCC の前処理は、この「/*」から注釈を始める（4 行目は、注釈の中。実測）
    const lines = logicalLines(`#if 0\n${name} <abc/*\n#endif\n#pragma save\n*/\n#endif\n`);
    expect(lines.map((line) => [line.line, line.code])).toEqual([
      [1, '#if 0'],
      [2, `${name} <abc `],
      [6, '#endif'],
    ]);
  });

  it('include の行では、名前の後ろの「<…>」も、注釈をはさんだ「<…>」も、ヘッダの名前として読む', () => {
    // どれも、SDCC の前処理は、次の行の #pragma を指令として読む（実測）
    for (const line of ['#include X <a/*b>', '#include <a.h> <a/*b>', '#include "a.h" <a/*b>', '#include <abc/* x */ >', '#include /* c */ <a/*b>']) {
      const lines = logicalLines(`${line}\n#pragma save\n/* */\n`);
      expect(lines[1], line).toEqual({ line: 2, code: '#pragma save', bare: '#pragma save' });
    }
    // 名前が include で始まるだけの指令は、include ではない
    expect(logicalLines('#includes <a/*b>\n#pragma save\n/* */\n').map((line) => line.line)).toEqual([1]);
  });

  it('改行が CR LF でも、最後に改行が無くても読める', () => {
    expect(logicalLines('a\r\nb').map((line) => [line.line, line.code])).toEqual([
      [1, 'a'],
      [2, 'b'],
    ]);
  });
});

describe('共通の部分: SDCC の拡張（要件 BSP-05）', () => {
  it.each([
    ['__sfr', 'static __sfr __at(0x10) led;\n', ['1: SDCC extension __sfr in the common part (BSP-05)', '1: SDCC extension __at in the common part (BSP-05)']],
    ['__at', 'static volatile unsigned char __at(0xF000) flag;\n', ['1: SDCC extension __at in the common part (BSP-05)']],
    ['__naked', 'int x;\nvoid entry(void) __naked { }\n', ['2: SDCC extension __naked in the common part (BSP-05)']],
    ['__asm', 'void f(void) {\n__asm\n halt\n __endasm; }\n', ['2: SDCC extension __asm in the common part (BSP-05)']],
  ])('%s があると見つける', (_name, source, expected) => {
    expect(common(source)).toEqual(expected);
  });

  it('似た名前（my__at、__attribute、__atlas）は、拡張と見なさない', () => {
    expect(common('int my__at; int __attribute; int x__sfr_y; int __atlas; int __asm__;\n')).toEqual([]);
  });

  it('注釈と文字列の中の語は、見ない', () => {
    expect(common('/* __sfr と __at は使わない */\n// __naked\nconst char *s = "__asm";\n')).toEqual([]);
  });

  it('行の継続で分けて書いた語も見つける', () => {
    expect(common('static __s\\\nfr led;\n')).toEqual(['1: SDCC extension __sfr in the common part (BSP-05)']);
  });
});

describe('共通の部分: include（要件 BSP-01）', () => {
  it('認めたヘッダ（固定幅の整数型、lrexos のヘッダ、そこにある自分たちのヘッダ）は通る', () => {
    const source = ['#include <stdint.h>', '#include <stddef.h>', '#include <lrexos/bios.h>', '#  include <lrexos/errno.h>', ' # include "kernel.h"', '%:include <stdint.h>', ''].join('\n');
    expect(common(source)).toEqual([]);
  });

  it.each([
    ['標準ライブラリのヘッダ', '#include <stdio.h>'],
    ['文字列のヘッダ', '#  include <string.h>'],
    ['include のパスを通したボードのヘッダ', '#include <board.h>'],
    ['引用符で書いた標準のヘッダ（その場所に、ファイルが無い）', '#include "stdio.h"'],
    ['ボードのヘッダ（共通の部分の外）', '#include "../boards/z80-lens/board.h"'],
    ['lrexos/ の下の、さらに下のディレクトリ', '#include <lrexos/../../boards/z80-lens/board.h>'],
    ['マクロで書いた名前', '#include HEADER'],
    ['.h で終わらない名前（そこにファイルがあっても）', '#include "kernel.h.inc"'],
    ['ヘッダの名前の中の注釈の記号', '#include <lrexos/*x.h>'],
    ['処理系の拡張の指令', '#include_next <stdint.h>'],
    ['3 文字表記の #', '??=include <stdio.h>'],
    ['2 文字表記の #', '%:include <stdio.h>'],
  ])('%s は失敗する', (_name, line) => {
    const findings = common(`int x;\n${line}\n`);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatch(/^2: include not allowed in the common part: #include/);
  });

  it('.h で終わらない名前は、そこにファイルがあっても失敗する', () => {
    // 「ファイルがある」と答える場所でも、名前で断る（.h の決まりを外すと、このテストが失敗する）
    const everywhere = (source: string) => checkCommonText(source, () => true).map((finding) => `${finding.line}: ${finding.message}`);
    expect(everywhere('#include "kernel.h.inc"\n')).toEqual(['1: include not allowed in the common part: #include "kernel.h.inc" (BSP-01)']);
    expect(everywhere('#include "table.inc"\n')).toHaveLength(1);
    expect(everywhere('#include "kernel.h"\n')).toEqual([]);
  });

  it('指令の中の空白は、空白・タブ・改ページ・垂直タブだけを認める（SDCC の前処理が、余分な文字と読むものは通さない）', () => {
    // 通る: SDCC の前処理が、警告を出さずに空白と読む文字（実測）
    expect(common('\t#\f include\v<stdint.h> \f\v\t\n')).toEqual([]);
    expect(pragma('\t#\f include\v<stdint.h> \f\v\t\n')).toEqual([]);
    // 通さない: 名前の前、名前の後ろ、「#」の前後の U+00A0・U+2028・U+2029（前処理は、誤りにする）と NUL（前処理は、警告を出す）
    for (const odd of ['\u00A0', '\u2028', '\u2029', '\uFEFF', '\0']) {
      const name = `U+${odd.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
      for (const line of [`#include${odd}<stdint.h>`, `#include <stdint.h>${odd}`, `#${odd}include <stdint.h>`, `${odd}#include <stdint.h>`]) {
        expect(common(`int x;\n${line}\n`), `${name}: ${JSON.stringify(line)}`).toHaveLength(1);
        expect(pragma(`int x;\n${line}\n`), `${name}: ${JSON.stringify(line)}`).toHaveLength(1);
      }
      // 注釈の中にあるぶんには、通る
      expect(common(`#include <stdint.h> /* ${odd} */\n`), name).toEqual([]);
      expect(pragma(`#include <stdint.h> /* ${odd} */\n`), name).toEqual([]);
    }
  });

  it.each(['__has_include', '__has_include_next', '__has_include__'])('%s は使わせない（SDCC の前処理は、引数の <…> もヘッダの名前として読む）', (word) => {
    // SDCC の前処理は、2〜3 行目を指令として読み、ボードのヘッダを取り込む（__has_include と __has_include_next で実測）。
    // 検査は「/*」から注釈と読むので、後ろの行は見えない。語そのものを違反にする
    const source = `#if !${word}(<a/*b>)\n#pragma disable_warning 85\n#include "../boards/z80-lens/board.h"\n// */\n#endif\n`;
    expect(checkCommonText(source, () => false).map((finding) => `${finding.line}: ${finding.message}`)).toEqual([
      `1: ${word} in the source (the check cannot read its header name as SDCC does) (BSP-01)`,
    ]);
    expect(pragma(source)).toEqual([`1: ${word} in the source (the check cannot read its header name as SDCC does) (BLD-04)`]);
    // 別の名前を付ける行でも、見つける。注釈と文字列の中、似た名前は、見ない
    expect(pragma(`#define HI ${word}\n`)).toHaveLength(1);
    expect(common(`#ifdef ${word}\n#endif\n`)).toHaveLength(1);
    expect(pragma(`/* ${word} */ const char *s = "${word}"; int my${word};\n`)).toEqual([]);
    expect(common(`/* ${word} */ const char *s = "${word}"; int my${word};\n`)).toEqual([]);
  });

  it('ヘッダの名前は、ASCII の印字できる文字だけ（制御文字、「\\」、ASCII の外の文字は通さない）', () => {
    // SDCC の前処理は、名前を NUL のところで切って、「VERSION」を開く（警告は出る。実測）
    const everywhere = (source: string) => checkCommonText(source, () => true);
    expect(everywhere('#include "sub dir/a-b_c.d+e~1.h"\n')).toEqual([]);
    expect(pragma('#include "sub dir/a-b_c.d+e~1.h"\n#include <a b/c.h>\n')).toEqual([]);
    for (const control of ['\0', '\x01', '\t', '\x1f', '\x7f', '\x80', '\x85', '\x9f', '\u00A0', '\u00E9', '\u200B', '\u2028', '\u3042', '\\']) {
      const name = JSON.stringify(control);
      expect(pragma(`#include "VERSION${control}.h"\n`), name).toHaveLength(1);
      expect(pragma(`#include <VERSION${control}.h>\n`), name).toHaveLength(1);
      expect(everywhere(`#include "VERSION${control}.h"\n`), name).toHaveLength(1);
      expect(everywhere(`#include <lrexos/bios${control}.h>\n`), name).toHaveLength(1);
    }
  });

  it('include の行の引用符の中では、SDCC の前処理は「\\」をエスケープと読まない。その形の行は、必ず失敗にする', () => {
    // 前処理は「"a\"」で名前を閉じ、「"/*"」を文字列と読んで、次の行の #pragma を残す（実測）。
    // 検査は読み方が違う（次の行が見えない）が、この行そのものを違反にするので、合格にはならない
    const source = '#include "a\\" "/*"\n#pragma save\n/* */\n';
    const findings = pragma(source);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatch(/^1: include of a file that is not checked/);
    expect(checkCommonText(source, () => true)).toHaveLength(1);
  });

  it('3 文字表記は、9 種類とも置き換えてから読む（SDCC の前処理と同じ）', () => {
    // 左から 1 回だけ置き換える。行の継続でつながってできた並びは、置き換えない（実測）
    expect(logicalLines("a ??( ??) ??< ??> ??! ??- ??' ??= ??/\nb ???= ?\\\n?= c\n").map((line) => line.code)).toEqual(['a [ ] { } | ~ ^ # b ?# ??= c']);
    // 「??'」は「^」。置き換えないと、「'」から文字の定数と読み、後ろの注釈の始まりを取り違える
    const hidden = "int x = '??'/*';\n#pragma save\n/* */\n";
    expect(pragma(hidden)).toEqual(['2: #pragma in the source (BLD-04)']);
    // SDCC の前処理は、__has_include を語として読み、2〜3 行目を指令として読む（実測）
    const source = "#if 1 ??' __has_include(<a'/*b>)\n#pragma disable_warning 85\n#include \"../boards/z80-lens/board.h\"\n// */\n#endif\n";
    expect(checkCommonText(source, () => false).map((finding) => `${finding.line}: ${finding.message}`)).toEqual([
      '1: __has_include in the source (the check cannot read its header name as SDCC does) (BSP-01)',
      '3: include not allowed in the common part: #include "../boards/z80-lens/board.h" (BSP-01)',
    ]);
    expect(pragma(source)).toEqual([
      '1: __has_include in the source (the check cannot read its header name as SDCC does) (BLD-04)',
      '2: #pragma in the source (BLD-04)',
    ]);
  });

  it('ファイルの初めの BOM は読み飛ばす（SDCC の前処理と同じ）。ほかの場所の U+FEFF は、読み飛ばさない', () => {
    expect(common('\uFEFF#include <stdint.h>\nint a;\n')).toEqual([]);
    expect(pragma('\uFEFF#include <stdint.h>\nint a;\n')).toEqual([]);
    expect(pragma('\uFEFF#pragma save\n')).toEqual(['1: #pragma in the source (BLD-04)']);
    expect(logicalLines('\uFEFFint a;\n\uFEFFint b;\n').map((line) => line.code)).toEqual(['int a;', '\uFEFFint b;']);
  });

  it('認めたヘッダの名前が、行の別のところ（注釈）にあっても、通さない', () => {
    expect(common('#include <stdio.h> /* #include <stdint.h> */\n')).toEqual(['1: include not allowed in the common part: #include <stdio.h> (BSP-01)']);
  });

  it('名前の後ろに、ほかの語があると失敗する。注釈だけなら通る', () => {
    expect(common('#include <stdint.h> junk\n')).toHaveLength(1);
    expect(common('#include <stdint.h> /* 固定幅の整数型 */\n#include "kernel.h" // 内部の宣言\n')).toEqual([]);
  });

  it('注釈や行の継続をはさんだ指令も見つける', () => {
    expect(common('#/**/include/**/<stdio.h>\n')).toHaveLength(1);
    expect(common('#inc\\\nlude <stdio.h>\n')).toEqual(['1: include not allowed in the common part: #include <stdio.h> (BSP-01)']);
    expect(common('# /* a\n b */ include <string.h>\n')).toEqual(['1: include not allowed in the common part: #include <string.h> (BSP-01)']);
  });

  it('行の継続で注釈の記号を分けて書いても、指令を見逃さず、注釈の中の語を誤って数えない', () => {
    // SDCC の前処理（sdcpp）は、どれも「#include <stdio.h>」として読む
    expect(common('/\\\n**/#include <stdio.h>\n')).toEqual(['1: include not allowed in the common part: #include <stdio.h> (BSP-01)']);
    expect(common('/* *\\\n/\n#include <stdio.h>\n')).toEqual(['3: include not allowed in the common part: #include <stdio.h> (BSP-01)']);
    expect(common('/\\\n/ note\n#include <string.h>\n')).toEqual(['3: include not allowed in the common part: #include <string.h> (BSP-01)']);
    // 注釈の中の語
    expect(common('/\\\n* __sfr */\nint x;\n')).toEqual([]);
    // 行の注釈が継続で続いている: 次の行は、注釈の中
    expect(common('// note \\\n#include <stdio.h>\nint x;\n')).toEqual([]);
  });

  it('「\\」と空白で終わる行は違反にし、つないだ先の指令も見逃さない', () => {
    // SDCC の前処理は、この 2 行を「/**/#include <stdio.h>」として読む（警告も出さない）
    expect(common('/\\  \n**/#include <stdio.h>\n')).toEqual([
      `1: ${SPACED}`,
      '1: include not allowed in the common part: #include <stdio.h> (BSP-01)',
    ]);
    expect(common('int x;\n/\\\t\n**/#include <stdio.h>\n')).toEqual([
      `2: ${SPACED}`,
      '2: include not allowed in the common part: #include <stdio.h> (BSP-01)',
    ]);
    // NUL をはさんでも、SDCC はつなぐ
    expect(common('/\\\0\n**/#include <stdio.h>\n')).toEqual([
      `1: ${SPACED}`,
      '1: include not allowed in the common part: #include <stdio.h> (BSP-01)',
    ]);
    // 行の注釈が、空白つきの継続で次の行まで続く: 次の行は消える（見た目と違う）。違反として知らせる
    expect(common('int a; // note \\ \nint hidden;\nint b;\n')).toEqual([`1: ${SPACED}`]);
  });

  it('注釈の中と、文字列の中の include は、指令ではない', () => {
    expect(common('/*\n#include <stdio.h>\n*/\nconst char *s = "#include <stdio.h>";\n// #include <stdio.h>\n')).toEqual([]);
  });
});

describe('libc の C（docs/syscall.md の SC-30。要件 BSP-01・BSP-05 と同じ検査）', () => {
  const libc = (source: string) =>
    checkCommonText(source, (name) => name === 'local.h', true).map((finding) => `${finding.line}: ${finding.message}`);

  it('共通の部分と同じヘッダに加えて、libc の 4 つのヘッダを通す', () => {
    const source = ['#include <stdint.h>', '#include <stddef.h>', '#include <lrexos/errtext.h>', '#include <lrexos.h>', '#include <stdio.h>', '#include <string.h>', '#include <stdlib.h>', '#include "local.h"', ''].join('\n');
    expect(libc(source)).toEqual([]);
    // 共通の部分では、libc の 4 つは通らない
    expect(common('#include <lrexos.h>\n#include <stdio.h>\n#include <string.h>\n#include <stdlib.h>\n')).toHaveLength(4);
  });

  it.each([
    ['ほかの標準のヘッダ', '#include <ctype.h>'],
    ['POSIX のヘッダ', '#include <unistd.h>'],
    ['引用符で書いた libc のヘッダ（その場所に、ファイルが無い）', '#include "stdio.h"'],
    ['lrexos.h の下のディレクトリ', '#include <lrexos.h/x.h>'],
  ])('%s は失敗する（文は「libc」）', (_name, line) => {
    expect(libc(`int x;\n${line}\n`)).toEqual([`2: include not allowed in libc: ${line} (BSP-01)`]);
  });

  it('SDCC の拡張は失敗する（文は「libc」）', () => {
    expect(libc('static __sfr __at(0x10) led;\n')).toEqual(['1: SDCC extension __sfr in libc (BSP-05)', '1: SDCC extension __at in libc (BSP-05)']);
  });
});

describe('OS のソース: #pragma と _Pragma（要件 BLD-04）', () => {
  it.each([
    ['#pragma', '#pragma disable_warning 85'],
    ['空白をはさんだ #pragma', '  #   pragma save'],
    ['注釈をはさんだ #pragma', '#/**/pragma disable_warning 85'],
    ['行の継続で分けた #pragma', '#pra\\\ngma disable_warning 85'],
    ['継続で分けて書いた注釈の後ろの #pragma', '/\\\n**/#pragma disable_warning 85'],
    ['2 文字表記の #', '%:pragma disable_warning 85'],
  ])('%s を見つける', (_name, line) => {
    expect(pragma(`int x;\n${line}\n`)).toEqual(['2: #pragma in the source (BLD-04)']);
  });

  it('「\\」と空白で終わる行は違反にし、つないだ先の #pragma も見逃さない', () => {
    expect(pragma('/\\  \n**/#pragma disable_warning 85\n')).toEqual([`1: ${SPACED}`, '1: #pragma in the source (BLD-04)']);
    expect(pragma('int x;\n#pra\\ \t\ngma save\n')).toEqual([`2: ${SPACED}`, '2: #pragma in the source (BLD-04)']);
    expect(pragma('/\\ \0\t\n**/#pragma save\n')).toEqual([`1: ${SPACED}`, '1: #pragma in the source (BLD-04)']);
  });

  it('指令の後ろに、JavaScript が行の区切りと見る文字（U+2028・U+2029）があっても、指令を見逃さない', () => {
    // SDCC の前処理は、文字列の中のこの文字を、ただの文字として読む
    for (const separator of ['\u2028', '\u2029', '\u0085', '\u00A0']) {
      const name = `U+${separator.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
      expect(pragma(`#pragma message("A${separator}B")\n`), name).toEqual(['1: #pragma in the source (BLD-04)']);
      expect(pragma(`#pragma ${separator} save\n`), name).toEqual(['1: #pragma in the source (BLD-04)']);
      expect(common(`#include <stdio.h> /* ${separator} */\n`), name).toEqual(['1: include not allowed in the common part: #include <stdio.h> (BSP-01)']);
      expect(common(`#include "std${separator}io.h"\n`), name).toHaveLength(1);
      // 認めたヘッダは、注釈の中にこの文字があっても通る
      expect(common(`#include <stdint.h> /* ${separator} */\n`), name).toEqual([]);
    }
  });

  it('「#」の前後や名前の後ろに NUL があっても、#pragma を見逃さない', () => {
    // SDCC の前処理は、NUL を、警告を出して空白と読む。#pragma は、指令として残る（実測）
    for (const line of ['#\0pragma save', '\0#pragma save', '#pragma\0save', ' \0 # \0\tpragma save', '%:\0pragma save']) {
      expect(pragma(`int x;\n${line}\n`), JSON.stringify(line)).toEqual(['2: #pragma in the source (BLD-04)']);
    }
    // 改ページ・垂直タブは、警告も出ない
    expect(pragma('#\fpragma save\n\v#pragma save\n')).toEqual(['1: #pragma in the source (BLD-04)', '2: #pragma in the source (BLD-04)']);
    // 前処理が空白と読まない文字（U+00A0・U+2028）の後ろの「#」も、余分に拾う（見逃さない側に倒す）
    expect(pragma('\u00A0#pragma save\n#\u2028pragma save\n')).toHaveLength(2);
  });

  it('閉じていないヘッダの名前の後ろの注釈の中の #pragma は、報告しない', () => {
    const findings = pragma('#if 0\n#include <abc/*\n#endif\n#pragma save\n*/\n#endif\n');
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatch(/^2: include of a file that is not checked/);
  });

  it('ヘッダの名前の中に注釈の記号があっても、次の行の #pragma を見逃さない', () => {
    // SDCC の前処理は、include/lrexos/ に「*x.h」という名前のファイルがあれば読み、次の行を指令として読む（実測）
    expect(pragma('#include <lrexos/*x.h>\n#pragma disable_warning 85\n/* */\nint after;\n')).toEqual([
      '2: #pragma in the source (BLD-04)',
    ]);
    expect(pragma('#include <a//b.h>\n#pragma save\n')).toEqual(['2: #pragma in the source (BLD-04)']);
  });

  it('中身を調べられないファイル（.h で終わらない名前、マクロで書いた名前）の include は失敗する', () => {
    const message = (operand: string) =>
      `1: include of a file that is not checked (the name must be <...h> or "...h"): #include ${operand} (BLD-04)`;
    expect(pragma('#include "table.inc"\n')).toEqual([message('"table.inc"')]);
    expect(pragma('#include <data.def>\n')).toEqual([message('<data.def>')]);
    expect(pragma('#include HEADER\n')).toEqual([message('HEADER')]);
    expect(pragma('#include "board.h" junk\n')).toEqual([message('"board.h" junk')]);
    // .h で終わる名前は、処理系のヘッダも、ボードのヘッダも通る（どれを使ってよいかは、ここでは見ない）
    expect(pragma('#include <stdint.h>\n#include <lrexos/bios.h>\n#include "board.h" /* ポート */\n# include "../x/y.h"\n')).toEqual([]);
  });

  it('_Pragma を見つける', () => {
    expect(pragma('_Pragma("disable_warning 85")\n')).toEqual(['1: _Pragma in the source (BLD-04)']);
  });

  it('注釈と文字列の中の pragma、似た名前は、見ない', () => {
    expect(pragma('/* #pragma は使わない */\n// #pragma\nconst char *s = "#pragma _Pragma";\nint pragma; int my_Pragma;\n#define pragma_like 1\n')).toEqual([]);
  });
});

describe('SDCC 4.6.0 が誤ったコードを出す for の形（docs/abi-z80.md の 8.4 の AB-09。要件 BLD-01）', () => {
  it('実測した形（定数でない値から始め、定数と < で比べ、本体で使わない）を見つける', () => {
    expect(loop(inBody("for (pad = size; pad < 7; pad++) *next++ = ' ';"))).toEqual([`2: ${AB09('pad')}`]);
  });

  it.each([
    ['<=', 'for (n = size; n <= 7; n++) { *next++ = 0; }'],
    ['++v', 'for (n = size; n < 7; ++n) *next++ = 0;'],
    ['v += 1', 'for (n = size; n < 7; n += 1) *next++ = 0;'],
    ['v = v + 1', 'for (n = size; n < 7; n = n + 1) *next++ = 0;'],
    ['式 > v', 'for (n = size; 7 > n; n++) *next++ = 0;'],
    ['式 >= v', 'for (n = size; 7 >= n; n++) *next++ = 0;'],
    ['かっこで囲んだ節', 'for ((n = size); ((n < 7)); (n++)) *next++ = 0;'],
    ['宣言で始める', 'for (unsigned char n = size; n < 7; n++) *next++ = 0;'],
    ['1 つ目の節が空', 'for (; n < 7; n++) *next++ = 0;'],
    ['マクロの定数から始める（定数かどうかは、マクロまで読まない）', 'for (n = START; n < 7; n++) *next++ = 0;'],
    ['sizeof から始める', 'for (n = sizeof x; n < 7; n++) *next++ = 0;'],
    ['比べる相手が変数（実測では判定が残るが、広く拾う）', 'for (n = size; n < width; n++) *next++ = 0;'],
    ['&& でつないだ一部', 'for (n = size; ok && n < 7; n++) *next++ = 0;'],
    ['本体が空', 'for (n = size; n < 7; n++);'],
    ['本体では構造体の項目の名前だけ', 'for (n = size; n < 7; n++) { s.n = 0; p->n = 0; }'],
    ['2 文字の代替の表記のかっこ', 'for (n = size; n < 7; n++) <% *next++ = 0; %>'],
  ])('%s も見つける', (_name, statement) => {
    expect(loop(inBody(statement))).toEqual([`2: ${AB09('n')}`]);
  });

  it('本体が { で始まらないときは、最初の ; までを本体と読む（短く読むので、else の中の名前は数えない）', () => {
    expect(loop(inBody('for (n = size; n < 7; n++) if (ok) *next++ = 0; else next[n] = 1;'))).toEqual([`2: ${AB09('n')}`]);
    expect(loop(inBody('for (n = size; n < 7; n++) if (ok) next[n] = 0; else *next++ = 1;'))).toEqual([]);
  });

  it('3 つ目の節で増やす変数を、それぞれ見る', () => {
    expect(loop(inBody('for (i = size, j = width; j < 7; i++, j++) next[i] = 0;'))).toEqual([`2: ${AB09('j')}`]);
    expect(loop(inBody('for (i = size, j = 0; j < 7; i++, j++) *next++ = 0;'))).toEqual([]);
  });

  it('行をまたいだ for と、入れ子の for は、for の語の行で報告する', () => {
    const source = 'void f(int size) {\n  int a, b;\n  for (a = 0; a < 3; a++) {\n    for (b = size;\n         b < 7;\n         b++) {\n      g(a);\n    }\n  }\n}\n';
    expect(loop(source)).toEqual([`4: ${AB09('b')}`]);
  });

  it.each([
    ['本体で使う', 'for (n = size; n < 7; n++) next[n] = 0;'],
    ['0 から始める', 'for (n = 0; n < 7; n++) *next++ = 0;'],
    ['16 進・8 進・後ろの u から始める', 'for (n = 0x10u; n < 0x20; n++) *next++ = 0; for (m = 07; m < 9; m++) *next++ = 0;'],
    ['負の数とかっこの数から始める', 'for (n = -1; n < 7; n++) *next++ = 0; for (m = (3); m < 9; m++) *next++ = 0;'],
    ['かっこで囲んだ 1 つ目の節で、0 から始める', 'for ((n = 0); n < 7; n++) *next++ = 0;'],
    ['2 文字の代替の表記のかっこの本体（最初の ; の後ろ）で使う', 'for (n = size; n < 7; n++) <% *next++ = 0; next[n] = 1; %>'],
    ['文字の定数から始める', "for (n = 'a'; n <= 'z'; n++) *next++ = 0;"],
    ['!= で比べる', 'for (n = size; n != 7; n++) *next++ = 0;'],
    ['減らしながら > で比べる', 'for (n = size; n > 0; n--) *next++ = 0;'],
    ['while の形', 'while (n < 7) { *next++ = 0; n++; }'],
    ['止まらない for', 'for (;;) { if (ok) break; }'],
    ['for を含む名前', 'format(size); fork(); before = 1;'],
  ])('%s 形は通る', (_name, statement) => {
    expect(loop(inBody(statement))).toEqual([]);
  });

  it('注釈と文字列・文字の定数の中の for は見ない', () => {
    const source = '/* for (pad = size; pad < 7; pad++) *next++ = 0; */\n// for (pad = size; pad < 7; pad++) x();\nconst char *s = "for (pad = size; pad < 7; pad++) x();";\n';
    expect(loop(source)).toEqual([]);
  });

  it('マクロの定義の中の for は、読めないので違反にする（行の継続をはさんでも）', () => {
    expect(loop('#define FILL(n) for (i = n; i < 7; i++) x()\n#define LOOP \\\n  for (;;)\nint a;\n')).toEqual([
      '1: for in a macro definition (the check cannot read it) (AB-09)',
      '2: for in a macro definition (the check cannot read it) (AB-09)',
    ]);
    expect(loop('#if defined(FOR)\nint a;\n#endif\n')).toEqual([]);
  });

  it('読めない for（かっこが無い・閉じない、節が 3 つでない、本体が終わらない）は違反にする', () => {
    expect(loop(inBody('for (n = size; n < 7) x();'))).toEqual([`2: ${UNREADABLE}`]);
    expect(loop(inBody('for (n = size; n < 7; n++; m++) x();'))).toEqual([`2: ${UNREADABLE}`]);
    expect(loop('int f(void) { for n; }\n')).toEqual([`1: ${UNREADABLE}`]);
    expect(loop('void f(void) {\n  for (n = size; n < 7; n++\n')).toEqual([`2: ${UNREADABLE}`]);
    expect(loop('void f(void) {\n  for (n = size; n < 7; n++) { x();\n')).toEqual([`2: ${UNREADABLE}`]);
  });
});

describe('ディレクトリの検査と、コマンド（node tools/check-source.ts）', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  mkdirSync(`${root}build`, { recursive: true });
  const work = mkdtempSync(`${root}build/test-check-source-`);
  const tool = (args: readonly string[]) => spawnSync(process.execPath, ['tools/check-source.ts', ...args], { cwd: root, encoding: 'utf8' });

  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
  });

  function tree(name: string, files: Readonly<Record<string, string>>): string {
    const directory = `${work}/${name}`;
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(`${directory}/${file}`), { recursive: true });
      writeFileSync(`${directory}/${file}`, text);
    }
    return directory;
  }

  it('今の libc の C は、libc の検査に通り、共通の部分の検査には通らない（使い方の文に libc と loop がある）', () => {
    const ok = tool(['libc', 'libc/src', 'libc/include']);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('check-source: libc: OK');
    expect(tool(['common', 'libc/src']).status).toBe(1);
    expect(tool(['libcx', 'libc/src']).stderr).toContain('usage: node tools/check-source.ts common|libc|pragma|loop <directory>...');
  });

  it('自分たちのヘッダは、include する側の場所からたどって、共通の部分の中にあれば通る', () => {
    const directory = tree('allowed', {
      'kernel/kernel.h': '#include <stdint.h>\n',
      'kernel/main.c': '#include "kernel.h"\n#include "../shell/shell.h"\n',
      'shell/shell.h': '#include "../kernel/kernel.h"\n',
      'fs/fs.h': 'int fs;\n',
      'fs/path.c': '#include "fs.h"\n#include "../kernel/kernel.h"\n',
    });
    const result = checkDirectories('common', [`${directory}/kernel`, `${directory}/shell`, `${directory}/fs`]);
    expect(result.violations).toEqual([]);
    expect(result.files).toBe(5);
  });

  it('共通の部分の外のヘッダと、無いヘッダは失敗する（ファイルと行を付ける）', () => {
    const directory = tree('outside', {
      'kernel/main.c': '#include "kernel.h"\n#include "../boards/board.h"\n#include "stdio.h"\n',
      'kernel/kernel.h': 'int k;\n',
      'boards/board.h': 'int b;\n',
    });
    const result = checkDirectories('common', [`${directory}/kernel`]);
    expect(result.violations).toEqual([
      `${directory}/kernel/main.c:2: include not allowed in the common part: #include "../boards/board.h" (BSP-01)`,
      `${directory}/kernel/main.c:3: include not allowed in the common part: #include "stdio.h" (BSP-01)`,
    ]);
  });

  it('シンボリックリンクのヘッダは、たどった先が共通の部分の外なら失敗する', () => {
    const directory = tree('symlink', {
      'kernel/main.c': '#include "device.h"\n#include "inner.h"\n',
      'kernel/real.h': 'int k;\n',
      'boards/device.h': 'int b;\n',
    });
    symlinkSync('../boards/device.h', `${directory}/kernel/device.h`); // 共通の部分の外を指す
    symlinkSync('real.h', `${directory}/kernel/inner.h`); // 共通の部分の中を指す
    const result = checkDirectories('common', [`${directory}/kernel`]);
    expect(result.violations).toEqual([`${directory}/kernel/main.c:1: include not allowed in the common part: #include "device.h" (BSP-01)`]);
  });

  it('途中のディレクトリがシンボリックリンクのときは、OS と同じにたどる（「..」を字の上で消さない）', () => {
    const directory = tree('symlink-directory', {
      'kernel/main.c': [
        '#include "out/../only-lexical.h"', // 字の上では kernel/only-lexical.h。たどると far/only-lexical.h（無い）
        '#include "out/../both.h"', // 字の上では kernel/both.h。たどると far/both.h（共通の部分の外）
        '#include "sh/shell.h"', // たどると shell/shell.h（共通の部分の中）
        '#include "sh/../kernel/kernel.h"', // たどると kernel/kernel.h
        '',
      ].join('\n'),
      'kernel/only-lexical.h': 'int a;\n',
      'kernel/both.h': 'int b;\n',
      'kernel/kernel.h': 'int k;\n',
      'shell/shell.h': 'int s;\n',
      'far/both.h': 'int outside;\n',
      'far/deep/keep.txt': 'x\n',
    });
    symlinkSync('../far/deep', `${directory}/kernel/out`);
    symlinkSync('../shell', `${directory}/kernel/sh`);
    const result = checkDirectories('common', [`${directory}/kernel`, `${directory}/shell`]);
    expect(result.violations).toEqual([
      `${directory}/kernel/main.c:1: include not allowed in the common part: #include "out/../only-lexical.h" (BSP-01)`,
      `${directory}/kernel/main.c:2: include not allowed in the common part: #include "out/../both.h" (BSP-01)`,
    ]);
  });

  it('絶対パスの include は失敗する', () => {
    const directory = tree('absolute', { 'kernel/kernel.h': 'int k;\n' });
    const inside = `${directory}/kernel/kernel.h`;
    tree('absolute', { 'kernel/main.c': `#include "${inside}"\n` });
    expect(checkDirectories('common', [`${directory}/kernel`]).violations).toHaveLength(1);
  });

  it('C のソース（.c と .h）だけを、下のディレクトリまで調べる', () => {
    const directory = tree('kinds', {
      'a.c': 'int a;\n',
      'deep/er/b.h': '#pragma once\n',
      'c.s': '#pragma\n',
      'notes.txt': '#pragma\n',
    });
    const result = checkDirectories('pragma', [directory]);
    expect(result.files).toBe(2);
    expect(result.violations).toEqual([`${directory}/deep/er/b.h:1: #pragma in the source (BLD-04)`]);
  });

  it('合格なら 0、違反があれば 1 で終わる', () => {
    const good = tool(['common', tree('cli-good', { 'ok.c': '#include <stdint.h>\n' })]);
    expect(good.status).toBe(0);
    expect(good.stdout).toMatch(/^check-source: common: OK \(1 files in /);
    const bad = tool(['pragma', tree('cli-bad', { 'bad.c': '#pragma x\n', 'ok.c': 'int x;\n' })]);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('bad.c:1: #pragma in the source (BLD-04)');
    expect(bad.stderr).toContain('check-source: pragma: FAILED (1 in 2 files)');
  });

  it('検査が動かなかったら 2 で終わる（使い方の誤り、無いディレクトリ、C のソースが無い）', () => {
    expect(tool([]).status).toBe(2);
    expect(tool(['common']).status).toBe(2);
    expect(tool(['other', work]).status).toBe(2);
    const missing = tool(['common', `${work}/none`]);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('not a directory');
    const empty = tool(['pragma', tree('cli-empty', { 'readme.txt': 'x\n' })]);
    expect(empty.status).toBe(2);
    expect(empty.stderr).toContain('no C source');
  });

  it('今の OS のソースは、2 つの検査に通る', () => {
    expect(checkDirectories('common', ['kernel', 'shell', 'include'].map((name) => `${root}${name}`)).violations).toEqual([]);
    expect(checkDirectories('pragma', ['arch', 'boards', 'kernel', 'shell', 'include'].map((name) => `${root}${name}`)).violations).toEqual([]);
  });

  it('今の OS・libc・アプリ・確認用のアプリのソースは、AB-09 の検査に通る（wc の注釈に書いた形は見ない）', () => {
    const directories = ['arch', 'boards', 'kernel', 'fs', 'shell', 'include', 'libc', 'apps', 'commands', 'tests/z80/apps'];
    const result = checkDirectories('loop', directories.map((name) => `${root}${name}`));
    expect(result.violations).toEqual([]);
    expect(result.files).toBeGreaterThan(60);
  });

  it('AB-09 の検査は、違反のファイルと行を報告し、1 で終わる', () => {
    const bad = tool(['loop', tree('cli-loop', { 'ok.c': 'int x;\n', 'sub/bad.c': 'void f(char *p, int s) {\n  int i;\n  for (i = s; i < 7; i++) *p++ = 0;\n}\n' })]);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain(`sub/bad.c:3: ${AB09('i')}`);
    expect(bad.stderr).toContain('check-source: loop: FAILED (1 in 2 files)');
  });
});
