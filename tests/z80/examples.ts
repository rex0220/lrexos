// 文書の枠（```` ``` ```` で囲んだ部分）を読み、`console` の枠の例を OS に打って確かめる道具。操作マニュアル
// （manual.test.ts。docs/architecture.md の AD-34）と、2 本のガイド（guide.test.ts。AD-41）のテストが使う。
//
// - 枠ごとに、新しく起動する。枠が `LrexOS v` で始まれば、起動の表示から比べる。ほかは、最初のプロンプトから比べる。
// - 枠の中の `lrex:/…$ <行>` を、打つ行として読む（プロンプトはカレントディレクトリの `/` で始まるので、
//   `lrex: <文>` の形のエラーの文とは見分けられる）。最後の行の後に出る、次のプロンプトは比べない。次のプロンプトは、
//   OS の `path_cwd` から作った 1 行として、出力の終わりにあることを確かめてから除く（Codex T4-m01）。
// - 枠の直前の行の `<!-- manual-test: dip=<値> led=<値> -->` は、起動の後に DIP スイッチを置く値と、枠の後の LED の値。
// - 確かめずに通すことが無いように、書き方の誤りは失敗にする（Codex T4-M03・E1-M01・A1-M01・A1-M02・I1-M01）。Markdown の
//   すべてを読む部品は使わず、文書の書き方を、ここで正しく読める狭い形に限る（AD-34）:
//   - 行は、CommonMark と同じく LF・CRLF・CR で分ける。
//   - 枠は、行の全体がちょうど ```` ``` ```` と言語の名前（`console` と、文書ごとに決めたもの）で始め、ちょうど
//     ```` ``` ```` で閉じる（終わりは CommonMark の決まりで見つける。`console` の枠の中の `~~~` などは出力）。閉じない
//     枠は誤り。`console` でない枠の中にも、`console` の枠の始まりらしい行を書かない。
//   - 枠の外では、3 つ以上の ` か ~ を含む行を、ほかに書かない。`<!--` を含む行と、字下げ 0〜3 で `<` から始まる行は、
//     注の行だけ。
//   - 注は、`dip`・`led` の片方か両方を 1 回ずつ、空白 1 つで区切り、0〜255 の 10 進（先頭の 0 なし）で書き、次の行が
//     `console` の枠の始まりであること。
import { expect } from 'vitest';
import { Kernel } from './kernel';
import { PROMPT, lf } from './machine';
import type { LrexMachine } from './machine';

/** プロンプトと、打つ行 */
export const PROMPT_LINE = /^lrex:(\/[^$]*)\$ (.+)$/;
/** `console` の枠の始まりらしい行（ほかの言語の枠の中で見つけたら、失敗にする） */
const CONSOLE_LIKE = /^\s*(`{3,}|~{3,})\s*console/;
/** 3 つ以上の ` か ~ の並び（枠の外では、枠の始まりの行のほかに書かない） */
const FENCE_RUN = /`{3,}|~{3,}/;
/** 注の行 */
const NOTE_LINE = /^<!-- manual-test: (.+) -->$/;

/** ``` で始まった枠を閉じる行か（CommonMark: 字下げ 0〜3、3 つ以上の `、後ろは空白だけ） */
function closes(line: string): boolean {
  return /^ {0,3}`{3,}[ \t]*$/.test(line);
}

/** `console` の枠 */
export interface Example {
  /** 枠の始まりの行（1 から数える） */
  line: number;
  text: string;
  dip?: number;
  led?: number;
}

/** 枠（注の値は、`console` の枠だけが持つ） */
export interface Block extends Example {
  language: string;
}

/** 注の中身（`dip=165 led=5`）を読む。誤りは、行の番号を付けて投げる。 */
function note(options: string, line: number): { dip?: number; led?: number } {
  const values: { dip?: number; led?: number } = {};
  const items = options.split(' ');
  for (const item of items) {
    const match = /^(dip|led)=(0|[1-9][0-9]{0,2})$/.exec(item);
    const name = match?.[1] as 'dip' | 'led' | undefined;
    const value = Number(match?.[2]);
    if (name === undefined || value > 255) {
      throw new Error(`line ${line}: bad manual-test item "${item}"`);
    }
    if (values[name] !== undefined) {
      throw new Error(`line ${line}: manual-test item "${name}" is repeated`);
    }
    values[name] = value;
  }
  return values;
}

/** 出力の終わりの、次のプロンプトの 1 行（`\nlrex:<cwd>$ `）を除いたもの。終わりがその形でなければ undefined。 */
export function withoutNextPrompt(transcript: string, cwd: string): string | undefined {
  const next = `\nlrex:${cwd}$ `;
  return transcript.endsWith(next) ? transcript.slice(0, transcript.length - next.length) : undefined;
}

/** 文書のすべての枠を、上から順に読む。`console` のほかに認める言語の名前を languages に渡す。 */
export function blocks(markdown: string, languages: readonly string[]): Block[] {
  const lines = markdown.split(/\r\n|\r|\n/); // CommonMark の行の終わり（Codex I1-M01）
  const allowed = ['console', ...languages];
  const found: Block[] = [];
  /** 注の値（キーは、注の次の行の番号） */
  const notes = new Map<number, { dip?: number; led?: number }>();
  for (let index = 0; index < lines.length; index++) {
    const current = lines[index] ?? '';
    const where = `line ${index + 1}`;
    if (FENCE_RUN.test(current)) {
      const language = allowed.find((name) => current === `\`\`\`${name}`);
      if (language === undefined) {
        const names = allowed.map((name) => `\`\`\`${name}`).join(' or ');
        throw new Error(`${where}: start a block with exactly ${names}, and write no other fences`);
      }
      let end = index + 1;
      while (end < lines.length && !closes(lines[end] ?? '')) {
        end++;
      }
      if (end >= lines.length) {
        throw new Error(`${where}: the block is not closed`);
      }
      if (lines[end] !== '```') {
        throw new Error(`line ${end + 1}: close the block by exactly \`\`\``);
      }
      const inside = lines.slice(index + 1, end);
      const hidden = language === 'console' ? -1 : inside.findIndex((text) => CONSOLE_LIKE.test(text));
      if (hidden >= 0) {
        throw new Error(`line ${index + 2 + hidden}: a console block inside a ${language} block`);
      }
      found.push({ line: index + 1, language, text: inside.join('\n'), ...notes.get(index) });
      index = end;
      continue;
    }
    if (current.includes('<!--') || /^ {0,3}</.test(current)) {
      const options = NOTE_LINE.exec(current)?.[1];
      if (options === undefined) {
        throw new Error(`${where}: write <!-- and lines starting with < only as a whole-line manual-test note`);
      }
      if (lines[index + 1] !== '```console') {
        throw new Error(`${where}: a manual-test note must be followed by a console block`);
      }
      notes.set(index + 1, note(options, index + 1));
    }
  }
  return found;
}

/** 文書の `console` の枠を、上から順に読む。 */
export function examples(markdown: string, languages: readonly string[]): Example[] {
  return blocks(markdown, languages)
    .filter(({ language }) => language === 'console')
    .map(({ language: _, ...example }) => example);
}

/** 起動したばかりの machine に、例の行を順に打って、出力が枠と同じことを確かめる。 */
export function checkExample(machine: LrexMachine, { text, dip, led }: Example): void {
  if (dip !== undefined) {
    machine.board.dip.setValue(dip);
  }
  const boot = lf(machine.boot.text);
  let transcript = text.startsWith('LrexOS v') ? boot : PROMPT;
  expect(boot.endsWith(PROMPT)).toBe(true);
  for (const line of text.split('\n')) {
    const typed = PROMPT_LINE.exec(line)?.[2];
    if (typed !== undefined) {
      transcript += machine.line(typed);
    }
  }
  // 最後に出た、次のプロンプトの 1 行を除く（OS のカレントディレクトリから作る）
  expect(withoutNextPrompt(transcript, new Kernel(machine).cwd())).toBe(text);
  if (led !== undefined) {
    expect(machine.board.leds.getState().value).toBe(led);
  }
  expect(machine.fs?.handles()).toEqual([]);
}
