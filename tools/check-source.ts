// SPDX-License-Identifier: MIT
//
// C のソースの検査（docs/architecture.md の 1.2 と 5.1。要件 BSP-01、BSP-05、BLD-04）。
//
//   node tools/check-source.ts common <ディレクトリ>...   共通の部分: SDCC の拡張と、認めていない include
//   node tools/check-source.ts libc <ディレクトリ>...     libc の C: common と同じ。libc の 4 つのヘッダも include してよい
//   node tools/check-source.ts pragma <ディレクトリ>...   OS・libc・アプリのソース: #pragma と _Pragma
//   node tools/check-source.ts loop <ディレクトリ>...     OS・libc・アプリのソース: SDCC 4.6.0 が誤ったコードを出す for の形
//                                                        （docs/abi-z80.md の 8.4 の AB-09）
//
// 終了コード: 0 = 合格、1 = 違反がある、2 = 使い方かファイルの誤り（検査が動かなかった）。
// Node 24 が、型を取り除いてそのまま動かす（docs/architecture.md の AD-11）。外部の部品は使わない。
//
// C の翻訳の順に合わせて読む: 行の継続をつなぐ → 注釈を空白にする → 行の初めの「#」の指令を見る。
// うっかり持ち込むのを見つけるための検査で、マクロで語を組み立てるような回り道までは追わない。

import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 共通の部分で使えない、SDCC の拡張の語（docs/architecture.md の AD-01）。 */
export const SDCC_EXTENSIONS: readonly string[] = ['__sfr', '__at', '__naked', '__asm'];

/** 共通の部分が include してよい、処理系のヘッダ。 */
export const SYSTEM_HEADERS: readonly string[] = ['stdint.h', 'stddef.h'];

/** libc の C のソースが、そのほかに include してよい、libc のヘッダ（docs/syscall.md の SC-11、SC-30）。 */
export const LIBC_HEADERS: readonly string[] = ['lrexos.h', 'stdio.h', 'string.h', 'stdlib.h'];

/** ファイルを取り込む指令。認めるのは #include だけ（ほかは、処理系の拡張）。 */
const INCLUDE_DIRECTIVES: readonly string[] = ['include', 'include_next', 'import'];
/**
 * 指令を見分ける形。見つける側は広く取る: 空白は、JavaScript の空白（\s）と NUL。
 * SDCC の前処理（sdcpp）は、指令の中の空白・タブ・改ページ・垂直タブを空白と読み、NUL も、警告を出して空白と読む（実測）。
 * JavaScript の空白のうち、ほかの文字（U+00A0・U+2028 など）は、sdcpp では空白でないが、ここでは指令として拾う（見逃すより、余分に拾う）。
 */
const DIRECTIVE = /^[\s\0]*(?:#|%:)[\s\0]*([A-Za-z_][A-Za-z0-9_]*)/;
/** 認める側は狭く取る: 「#」と名前の前が、sdcpp が警告を出さずに空白と読む文字（空白・タブ・改ページ・垂直タブ）だけ。 */
const PLAIN_DIRECTIVE = /^[ \t\f\v]*(?:#|%:)[ \t\f\v]*[A-Za-z_]/;
/** 論理行のここまでが include の指令なら、この行の「<…>」は、ヘッダの名前（名前の後ろに、ほかの語があっても）。 */
const INCLUDE_LINE = /^[\s\0]*(?:#|%:)[\s\0]*(?:include|include_next|import)(?![A-Za-z0-9_])/;

/** sdcpp が、指令の中で警告を出さずに空白と読む文字か。 */
function isDirectiveBlank(c: string | undefined): boolean {
  return c === ' ' || c === '\t' || c === '\f' || c === '\v';
}

/** 前後の空白（空白・タブ・改ページ・垂直タブ）だけを取る。ほかの文字（NUL、U+00A0、U+2028 など）は残す。 */
function trimDirectiveBlanks(text: string): string {
  let from = 0;
  let to = text.length;
  while (from < to && isDirectiveBlank(text[from])) {
    from++;
  }
  while (to > from && isDirectiveBlank(text[to - 1])) {
    to--;
  }
  return text.slice(from, to);
}

/** 注釈を除き、行の継続をつないだ、1 つの論理行。 */
export interface LogicalLine {
  /** 論理行が始まる、ファイルの中の行（1 から）。 */
  readonly line: number;
  /** 注釈を空白 1 つにした文。文字列と文字の定数は、そのまま残す（include の名前を読むため）。 */
  readonly code: string;
  /** code から、文字列と文字の定数の中身も除いた文（識別子を探すため）。 */
  readonly bare: string;
}

export interface Finding {
  readonly line: number;
  readonly message: string;
}

/** logicalLines の結果のほかに、読み方が処理系によって分かれる行を持つ。 */
export interface ScannedSource {
  readonly lines: readonly LogicalLine[];
  /**
   * 行の終わりが「\」と空白（空白・タブ・改ページ・垂直タブ・NUL）になっている行（1 から）。
   * C の規格では行の継続ではないが、SDCC の前処理（sdcpp。GCC の cpp と同じ）は、継続としてつなぐ。
   */
  readonly spacedContinuations: readonly number[];
}

/** 3 文字表記（「??」に続く文字と、置き換える文字）。sdcpp は、左から 1 回だけ置き換える（「???=」は「?#」。実測）。 */
const TRIGRAPHS: Readonly<Record<string, string>> = {
  '=': '#',
  '(': '[',
  '/': '\\',
  ')': ']',
  "'": '^',
  '<': '{',
  '!': '|',
  '>': '}',
  '-': '~',
};

/** sdcpp が、「\」と改行の間にあっても行の継続と見なす文字（空白・タブ・改ページ・垂直タブ・NUL。実測）。 */
function isContinuationBlank(c: string | undefined): boolean {
  return c === ' ' || c === '\t' || c === '\f' || c === '\v' || c === '\0';
}

/**
 * C のソースを論理行に分ける。C の翻訳の順のとおり、3 つの段に分けて行う。
 *   1. ファイルの初めの BOM を取り（sdcpp も読み飛ばす。実測）、改行をそろえ、3 文字表記（9 種類）を置き換える。
 *      「??=」（#）と「??/」（\）のほかに、「??'」（^）も読み方を変える（置き換えないと、「'」を文字の定数の始まりと読む）
 *   2. 行の継続（行の終わりの \）を、すべて取り除く（文字ごとに、元の行の番号を覚えておく）。
 *      「\」と改行の間に空白がある行も、SDCC の前処理と同じに、継続としてつなぐ（その行を、別に報告する）
 *   3. その結果の上で、ブロックの注釈、行の注釈、文字列と文字の定数を見分ける。
 *      include の指令の行の「<…>」は、ヘッダの名前として、ひとかたまりに読む（中の「/*」「//」は、注釈ではない）。
 *      同じ論理行に「>」が無いときは、「<」は、ただの記号（sdcpp と同じ。実測）
 * 2 を 3 より先に終えるので、行の継続で分けて書いた注釈の記号（「/」「\」改行「*」）も、注釈になる。
 */
export function scanSource(source: string): ScannedSource {
  // ---- 1 ----
  const text = source
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\?\?([=(/)'<!>-])/g, (_all, c: string) => TRIGRAPHS[c] ?? c);

  // ---- 2 ----
  const chars: string[] = [];
  const lineOf: number[] = []; // chars の各文字の、元の行（1 から）
  const spacedContinuations: number[] = [];
  let physical = 1;
  for (let at = 0; at < text.length; at++) {
    const c = text[at] ?? '';
    if (c === '\\') {
      let end = at + 1;
      while (isContinuationBlank(text[end])) {
        end++;
      }
      if (text[end] === '\n') {
        if (end > at + 1) {
          spacedContinuations.push(physical);
        }
        at = end;
        physical++;
        continue;
      }
    }
    chars.push(c);
    lineOf.push(physical);
    if (c === '\n') {
      physical++;
    }
  }

  // ---- 3 ----
  const lines: LogicalLine[] = [];
  let code = '';
  let bare = '';
  let start: number | undefined; // 今の論理行が始まった、元の行
  let state: 'code' | 'block' | 'line' | 'string' | 'char' | 'header' = 'code';

  /** from の後ろ、同じ論理行の中に「>」があるか。 */
  const closesOnLine = (from: number): boolean => {
    for (let at = from + 1; at < chars.length && chars[at] !== '\n'; at++) {
      if (chars[at] === '>') {
        return true;
      }
    }
    return false;
  };

  for (let at = 0; at < chars.length; at++) {
    const c = chars[at] ?? '';
    const next = chars[at + 1] ?? '';
    start ??= lineOf[at] ?? 1;
    if (c === '\n') {
      if (state === 'block') {
        continue; // ブロックの注釈は、行をまたいでも 1 つの空白
      }
      state = 'code'; // 行の注釈と、閉じていない文字列・文字の定数は、行の終わりで終わる
      lines.push({ line: start, code, bare });
      code = '';
      bare = '';
      start = undefined;
      continue;
    }
    switch (state) {
      case 'code':
        if (c === '/' && next === '*') {
          state = 'block';
          at++;
          code += ' ';
          bare += ' ';
        } else if (c === '/' && next === '/') {
          state = 'line';
          at++;
        } else if (c === '"' || c === "'") {
          state = c === '"' ? 'string' : 'char';
          code += c;
          bare += c;
        } else if (c === '<' && INCLUDE_LINE.test(code) && closesOnLine(at)) {
          state = 'header';
          code += c;
          bare += c;
        } else {
          code += c;
          bare += c;
        }
        break;
      case 'header':
        // ヘッダの名前（<…>）: 「>」まで、そのまま読む。エスケープも注釈も無い
        code += c;
        if (c === '>') {
          state = 'code';
          bare += c;
        }
        break;
      case 'block':
        if (c === '*' && next === '/') {
          state = 'code';
          at++;
        }
        break;
      case 'line':
        break;
      case 'string':
      case 'char': {
        const quote = state === 'string' ? '"' : "'";
        if (c === '\\' && next !== '' && next !== '\n') {
          code += c + next; // エスケープ（\" など）は、定数を閉じない
          at++;
        } else if (c === quote) {
          state = 'code';
          code += c;
          bare += c;
        } else {
          code += c;
        }
        break;
      }
    }
  }
  if (start !== undefined && (code !== '' || bare !== '')) {
    lines.push({ line: start, code, bare });
  }
  return { lines, spacedContinuations };
}

/** C のソースを論理行に分ける（scanSource の、論理行だけ）。 */
export function logicalLines(source: string): readonly LogicalLine[] {
  return scanSource(source).lines;
}

/**
 * 「\」と空白で終わる行を、違反にする。処理系によって読み方が分かれ（C の規格と、ホストの一部のコンパイラは
 * 継続にしない。SDCC はつなぐ）、次の行が、見た目と違って注釈や指令の続きになる。
 */
function spacedContinuationFindings(scanned: ScannedSource): Finding[] {
  return scanned.spacedContinuations.map((line) => ({
    line,
    message: 'backslash followed by white space at the end of a line (SDCC joins the next line; remove the white space)',
  }));
}

/** 前処理の指令。plain は、「#」と名前の前が、ふつうの空白だけであること（認める include は、これが要る）。 */
interface Directive {
  readonly name: string;
  readonly rest: string;
  readonly plain: boolean;
}

/**
 * 論理行が前処理の指令なら、指令の名前と、その後ろの文を返す（「%:」は「#」の別の書き方）。
 * 名前までを正規表現で読み、後ろは、そのまま切り出す（正規表現の「.」は、U+2028・U+2029 に一致しない。
 * 指令の後ろにこの文字があっても、指令を見逃さない）。
 * 後ろの文の前後から取るのは、ふつうの空白だけ（JavaScript の trim() は、sdcpp が余分な文字と読むものまで取る）。
 */
function directive(line: LogicalLine): Directive | undefined {
  const match = DIRECTIVE.exec(line.code);
  if (match?.[1] === undefined) {
    return undefined;
  }
  return {
    name: match[1],
    rest: trimDirectiveBlanks(line.code.slice(match[0].length)),
    plain: PLAIN_DIRECTIVE.test(line.code),
  };
}

/**
 * 「"…"」「<…>」の中の、ヘッダの名前として認める文字の並び。
 * ASCII の、印字できる文字と空白だけ（0x20〜0x7E）。そのうち、引用符・山かっこ・「\」は認めない。
 *   - 制御文字: sdcpp は、名前を NUL のところで切って開く（「"VERSION<NUL>.h"」は、VERSION を開く。実測）
 *   - 「\」: sdcpp は、include の行の「"…"」の中では、エスケープと読まない（検査は、読み分けない）
 *   - ASCII の外: 見えない文字、空白に見える文字を、名前に入れさせない
 */
const HEADER_NAME = '[\\x20\\x21\\x23-\\x3b\\x3d\\x3f-\\x5b\\x5d-\\x7e]+';
const SYSTEM_NAME = new RegExp(`^<(${HEADER_NAME})>$`);
const QUOTED_NAME = new RegExp(`^"(${HEADER_NAME})"$`);
/** 中身を調べられるファイルの名前（.h で終わる）。 */
const CHECKED_NAME = new RegExp(`^(?:<${HEADER_NAME}\\.h>|"${HEADER_NAME}\\.h")$`);

/**
 * __has_include と __has_include_next（名前がこの語で始まるもの）を使っていれば、違反を足す。
 * sdcpp は、この語の引数の「<…>」も、ヘッダの名前としてひとかたまりに読む（実測）。検査は、include の指令の行でしか
 * そう読まないので、「#if __has_include(<a/…>)」の後ろを、sdcpp と違って注釈と読み、指令を見逃す。使わせない。
 */
function hasIncludeFindings(line: LogicalLine, requirement: string, findings: Finding[]): void {
  for (const word of identifiers(line.bare)) {
    if (word.startsWith('__has_include')) {
      findings.push({
        line: line.line,
        message: `${word} in the source (the check cannot read its header name as SDCC does) (${requirement})`,
      });
    }
  }
}

/** 文の中の識別子を、左から順に返す。 */
function identifiers(text: string): string[] {
  return text.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
}

/**
 * 共通の部分（libc を検査するときは libc）の 1 つのファイルを検査する。
 * quotedHeaderAllowed は、「"名前"」の形の include を、認めるかどうかを答える（ファイルの場所から調べる）。
 * libc が true なら、libc の 4 つのヘッダ（LIBC_HEADERS）の include も認め、文の「the common part」を「libc」にする。
 */
export function checkCommonText(source: string, quotedHeaderAllowed: (name: string) => boolean, libc = false): Finding[] {
  const part = libc ? 'libc' : 'the common part';
  const scanned = scanSource(source);
  const findings: Finding[] = spacedContinuationFindings(scanned);
  for (const line of scanned.lines) {
    for (const word of identifiers(line.bare)) {
      if (SDCC_EXTENSIONS.includes(word)) {
        findings.push({ line: line.line, message: `SDCC extension ${word} in ${part} (BSP-05)` });
      }
    }
    hasIncludeFindings(line, 'BSP-01', findings);
    const found = directive(line);
    if (found === undefined || !INCLUDE_DIRECTIVES.includes(found.name)) {
      continue;
    }
    const system = SYSTEM_NAME.exec(found.rest);
    const quoted = QUOTED_NAME.exec(found.rest);
    let allowed = false;
    if (!found.plain) {
      allowed = false; // 「#」や名前の前に、ふつうの空白でない文字がある
    } else if (found.name === 'include' && system?.[1] !== undefined) {
      allowed =
        SYSTEM_HEADERS.includes(system[1]) ||
        (libc && LIBC_HEADERS.includes(system[1])) ||
        /^lrexos\/[a-z0-9_]+\.h$/.test(system[1]);
    } else if (found.name === 'include' && quoted?.[1] !== undefined) {
      // 名前は .h で終わること（検査は .c と .h を調べる。ほかの名前のファイルの中身は、調べられない）
      allowed = quoted[1].endsWith('.h') && quotedHeaderAllowed(quoted[1]);
    }
    if (!allowed) {
      findings.push({ line: line.line, message: `include not allowed in ${part}: #${found.name} ${found.rest} (BSP-01)` });
    }
  }
  return findings.sort((a, b) => a.line - b.line);
}

/**
 * OS・libc・アプリの 1 つのファイルに、警告を消すための #pragma と _Pragma が無いことを検査する。
 * あわせて、include する名前が .h で終わることを確かめる（中身を調べられないファイルを、取り込ませない）。
 */
export function checkPragmaText(source: string): Finding[] {
  const scanned = scanSource(source);
  const findings: Finding[] = spacedContinuationFindings(scanned);
  for (const line of scanned.lines) {
    const found = directive(line);
    if (found?.name === 'pragma') {
      findings.push({ line: line.line, message: '#pragma in the source (BLD-04)' });
    }
    // 検査は .c と .h を調べる。ほかの名前のファイルや、マクロで書いた名前を include されると、その中身を調べられない
    hasIncludeFindings(line, 'BLD-04', findings);
    if (found !== undefined && INCLUDE_DIRECTIVES.includes(found.name) && !(found.plain && CHECKED_NAME.test(found.rest))) {
      findings.push({
        line: line.line,
        message: `include of a file that is not checked (the name must be <...h> or "...h"): #${found.name} ${found.rest} (BLD-04)`,
      });
    }
    if (identifiers(line.bare).includes('_Pragma')) {
      findings.push({ line: line.line, message: '_Pragma in the source (BLD-04)' });
    }
  }
  return findings.sort((a, b) => a.line - b.line);
}

// ---- SDCC 4.6.0 が誤ったコードを出す for の形（docs/abi-z80.md の 8.4 の AB-09）----

/** 字句。text は、注釈と、文字列・文字の定数の中身を除いた文から切り出したもの（定数は "" と '' になる）。 */
interface Token {
  readonly text: string;
  readonly line: number;
}

/** 2 文字以上の記号（長いものから試す）。2 文字の代替の表記は、元の記号に読み替える。 */
const PUNCTUATORS: readonly string[] = [
  '%:%:', '>>=', '<<=', '...',
  '->', '++', '--', '<<', '>>', '<=', '>=', '==', '!=', '&&', '||',
  '*=', '/=', '%=', '+=', '-=', '&=', '^=', '|=', '##', '<:', ':>', '<%', '%>', '%:',
];
const DIGRAPHS: Readonly<Record<string, string>> = { '<:': '[', ':>': ']', '<%': '{', '%>': '}', '%:': '#', '%:%:': '##' };
const IDENTIFIER = /[A-Za-z_][A-Za-z0-9_]*/y;
/** 前処理の数（pp-number）。指数の符号も、数の一部として読む。 */
const PP_NUMBER = /\.?[0-9](?:[eEpP][+-]|[A-Za-z0-9_.])*/y;
/** 数の定数（10 進・8 進・16 進と、後ろの u・l）。 */
const INTEGER_CONSTANT = /^(?:0[xX][0-9A-Fa-f]+|[0-9]+)[uUlL]*$/;

/** 論理行の bare を、字句に分ける。 */
function tokenize(text: string, line: number, into: Token[]): void {
  let at = 0;
  while (at < text.length) {
    const c = text[at] ?? '';
    if (/[\s\0]/.test(c)) {
      at++;
      continue;
    }
    IDENTIFIER.lastIndex = at;
    PP_NUMBER.lastIndex = at;
    const word = IDENTIFIER.exec(text) ?? PP_NUMBER.exec(text);
    if (word !== null) {
      into.push({ text: word[0], line });
      at += word[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      const end = text.indexOf(c, at + 1); // bare では、定数の中身は無い（閉じていなければ、行の終わりまで）
      const close = end < 0 ? text.length : end + 1;
      into.push({ text: text.slice(at, close), line });
      at = close;
      continue;
    }
    const mark = PUNCTUATORS.find((candidate) => text.startsWith(candidate, at)) ?? c;
    into.push({ text: DIGRAPHS[mark] ?? mark, line });
    at += mark.length;
  }
}

const OPENERS: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' };

/** tokens[from] の開きかっこに対応する、閉じかっこの位置。閉じなければ undefined。 */
function closing(tokens: readonly Token[], from: number): number | undefined {
  const stack: string[] = [];
  for (let at = from; at < tokens.length; at++) {
    const text = tokens[at]?.text ?? '';
    const close = OPENERS[text];
    if (close !== undefined) {
      stack.push(close);
    } else if (text === ')' || text === ']' || text === '}') {
      if (stack.pop() !== text) {
        return undefined;
      }
      if (stack.length === 0) {
        return at;
      }
    }
  }
  return undefined;
}

/** かっこの外（深さ 0）にある separator で分ける。 */
function splitTop(tokens: readonly string[], separator: string): string[][] {
  const parts: string[][] = [[]];
  let depth = 0;
  for (const text of tokens) {
    if (OPENERS[text] !== undefined) {
      depth++;
    } else if (text === ')' || text === ']' || text === '}') {
      depth--;
    } else if (depth === 0 && text === separator) {
      parts.push([]);
      continue;
    }
    parts[parts.length - 1]?.push(text);
  }
  return parts;
}

/** 全体を囲むかっこを、外から取る。 */
function stripParens(tokens: readonly string[]): readonly string[] {
  let inner = tokens;
  while (inner[0] === '(' && inner[inner.length - 1] === ')') {
    const asTokens = inner.map((text) => ({ text, line: 0 }));
    if (closing(asTokens, 0) !== inner.length - 1) {
      break;
    }
    inner = inner.slice(1, -1);
  }
  return inner;
}

function isIdentifier(text: string | undefined): text is string {
  return text !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(text);
}

/** 3 つ目の節で増やす変数（v++・++v・v += 式・v = v + 式）。 */
function incremented(clause: readonly string[]): string[] {
  const names: string[] = [];
  for (const raw of splitTop(clause, ',')) {
    const part = stripParens(raw);
    const [first, second, third, fourth] = part;
    if (part.length === 2 && isIdentifier(first) && second === '++') {
      names.push(first);
    } else if (part.length === 2 && first === '++' && isIdentifier(second)) {
      names.push(second);
    } else if (part.length >= 3 && isIdentifier(first) && second === '+=') {
      names.push(first);
    } else if (part.length >= 5 && isIdentifier(first) && second === '=' && third === first && fourth === '+') {
      names.push(first);
    }
  }
  return names;
}

/** 2 つ目の節に、name の「<」「<=」の比べ（name < 式・式 > name など）があるか。&& でつないだ一部でもよい。 */
function comparesBelow(clause: readonly string[], name: string): boolean {
  return splitTop(clause, '&&').some((raw) => {
    const part = stripParens(raw);
    const last = part.length - 1;
    return (
      (part.length >= 3 && part[0] === name && (part[1] === '<' || part[1] === '<=')) ||
      (part.length >= 3 && part[last] === name && (part[last - 1] === '>' || part[last - 1] === '>='))
    );
  });
}

/** 1 つ目の節が、name に数の定数か文字の定数を入れるか（式・マクロ・空の節は、入れないと読む）。 */
function startsFromConstant(clause: readonly string[], name: string): boolean {
  for (const raw of splitTop(clause, ',')) {
    const part = stripParens(raw);
    for (let at = 0; at + 1 < part.length; at++) {
      if (part[at] !== name || part[at + 1] !== '=' || part[at - 1] === '.' || part[at - 1] === '->') {
        continue;
      }
      let value = stripParens(part.slice(at + 2));
      if (value[0] === '-' || value[0] === '+') {
        value = stripParens(value.slice(1));
      }
      const [only] = value;
      return value.length === 1 && only !== undefined && (INTEGER_CONSTANT.test(only) || /^'.*'$/.test(only));
    }
  }
  return false;
}

/** 本体（字句の並び）に、name を、構造体の項目でない名前として使っているか。 */
function usesName(body: readonly Token[], name: string): boolean {
  return body.some((token, at) => token.text === name && body[at - 1]?.text !== '.' && body[at - 1]?.text !== '->');
}

/** for の本体の字句。{ で始まれば対応する } まで、ほかは最初の ;（かっこの外）まで。読めなければ undefined。 */
function loopBody(tokens: readonly Token[], from: number): readonly Token[] | undefined {
  if (tokens[from]?.text === '{') {
    const end = closing(tokens, from);
    return end === undefined ? undefined : tokens.slice(from + 1, end);
  }
  let depth = 0;
  for (let at = from; at < tokens.length; at++) {
    const text = tokens[at]?.text ?? '';
    if (OPENERS[text] !== undefined) {
      depth++;
    } else if (text === ')' || text === ']' || text === '}') {
      depth--;
      if (depth < 0) {
        return undefined;
      }
    } else if (depth === 0 && text === ';') {
      return tokens.slice(from, at);
    }
  }
  return undefined;
}

/**
 * OS・libc・アプリの 1 つのファイルに、SDCC 4.6.0 が最初の判定を落としたコードを出す for の形が無いことを検査する
 * （docs/abi-z80.md の 8.4 の AB-09）。実測した形より広く拾う: 3 つ目の節で増やす変数が、2 つ目の節で「<」「<=」と
 * 比べられ、1 つ目の節で数か文字の定数から始まらず、本体で使われなければ、違反にする。
 * マクロの定義の中の for と、読めない for は、調べられないので違反にする。
 */
export function checkLoopText(source: string): Finding[] {
  const findings: Finding[] = [];
  const tokens: Token[] = [];
  for (const line of scanSource(source).lines) {
    const found = directive(line);
    if (found === undefined) {
      tokenize(line.bare, line.line, tokens);
    } else if (found.name === 'define' && identifiers(line.bare).includes('for')) {
      findings.push({ line: line.line, message: 'for in a macro definition (the check cannot read it) (AB-09)' });
    }
  }
  tokens.forEach((token, at) => {
    if (token.text !== 'for') {
      return;
    }
    const unreadable = { line: token.line, message: 'for statement that the check cannot read (AB-09)' };
    const end = tokens[at + 1]?.text === '(' ? closing(tokens, at + 1) : undefined;
    const clauses = end === undefined ? [] : splitTop(tokens.slice(at + 2, end).map((item) => item.text), ';');
    const body = end === undefined ? undefined : loopBody(tokens, end + 1);
    const [init, condition, step] = clauses;
    if (clauses.length !== 3 || init === undefined || condition === undefined || step === undefined || body === undefined) {
      findings.push(unreadable);
      return;
    }
    for (const name of new Set(incremented(step))) {
      if (comparesBelow(condition, name) && !startsFromConstant(init, name) && !usesName(body, name)) {
        findings.push({
          line: token.line,
          message:
            `for loop that SDCC 4.6.0 may compile without its first test: ${name} does not start from a number constant ` +
            'and is not used in the body (write it as a while loop) (AB-09)',
        });
      }
    }
  });
  return findings.sort((a, b) => a.line - b.line);
}

/** ディレクトリの下の C のソース（.c と .h）を、名前の順に集める。 */
function collectSources(directory: string, into: string[]): void {
  for (const name of readdirSync(directory).sort()) {
    const path = `${directory}/${name}`;
    const stat = statSync(path);
    if (stat.isDirectory()) {
      collectSources(path, into);
    } else if (stat.isFile() && /\.[ch]$/.test(name)) {
      into.push(path);
    }
  }
}

/** path が、directory の下にあるか。 */
function isInside(path: string, directory: string): boolean {
  const from = relative(directory, path);
  return from !== '' && from !== '..' && !from.startsWith(`..${sep}`) && !isAbsolute(from);
}

export interface SourceResult {
  /** 「ファイル:行: 文」の形の違反。 */
  readonly violations: readonly string[];
  /** 検査した C のソースの数。 */
  readonly files: number;
}

/** ディレクトリの下の C のソースを検査する。ディレクトリが無いか、読めなければ、例外を投げる。 */
export function checkDirectories(mode: 'common' | 'libc' | 'pragma' | 'loop', directories: readonly string[]): SourceResult {
  const files: string[] = [];
  for (const directory of directories) {
    if (!existsSync(directory) || !statSync(directory).isDirectory()) {
      throw new Error(`not a directory: ${directory}`);
    }
    collectSources(directory.replace(/\/+$/, ''), files);
  }
  // 共通の部分の中かどうかは、シンボリックリンクをたどった先の、実際の場所で比べる。
  // realpathSync.native は、OS と同じに、名前を左から 1 つずつたどる（先に「..」を字の上で消さない）。
  const roots = directories.map((directory) => realpathSync.native(directory));
  const violations: string[] = [];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    const findings =
      mode === 'pragma'
        ? checkPragmaText(source)
        : mode === 'loop'
          ? checkLoopText(source)
          : checkCommonText(source, (name) => {
            // include する側のファイルの場所からたどった先に、ファイルがあり、共通の部分の中にあること
            // コンパイラと同じに、include する側の場所に名前をそのまま続けて、OS にたどらせる。
            // path.resolve は使わない（途中がシンボリックリンクのとき、「..」を字の上で消すと、別の場所になる）。
            if (isAbsolute(name)) {
              return false;
            }
            const target = `${dirname(file)}/${name}`;
            if (!existsSync(target) || !statSync(target).isFile()) {
              return false;
            }
            const real = realpathSync.native(target);
            return roots.some((root) => isInside(real, root));
          }, mode === 'libc');
    for (const finding of findings) {
      violations.push(`${file}:${finding.line}: ${finding.message}`);
    }
  }
  return { violations, files: files.length };
}

function main(argv: readonly string[]): number {
  const [mode, ...directories] = argv;
  if ((mode !== 'common' && mode !== 'libc' && mode !== 'pragma' && mode !== 'loop') || directories.length === 0) {
    process.stderr.write('usage: node tools/check-source.ts common|libc|pragma|loop <directory>...\n');
    return 2;
  }
  let result: SourceResult;
  try {
    result = checkDirectories(mode, directories);
  } catch (error) {
    process.stderr.write(`check-source: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  if (result.files === 0) {
    process.stderr.write(`check-source: no C source (.c, .h) in: ${directories.join(' ')}\n`);
    return 2;
  }
  for (const violation of result.violations) {
    process.stderr.write(`${violation}\n`);
  }
  if (result.violations.length > 0) {
    process.stderr.write(`check-source: ${mode}: FAILED (${result.violations.length} in ${result.files} files)\n`);
    return 1;
  }
  process.stdout.write(`check-source: ${mode}: OK (${result.files} files in ${directories.join(' ')})\n`);
  return 0;
}

if (process.argv[1] !== undefined && process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
