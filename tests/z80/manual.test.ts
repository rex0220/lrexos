// 操作マニュアル（docs/manual.md）の `console` の枠の例を、初期 FS（build/rootfs.json）で起動した OS に打って、
// 出力が枠と同じことを確かめる（docs/architecture.md の AD-34。Phase 4 Step 5）。
//
// - 枠ごとに、新しく起動する。枠が `LrexOS v` で始まれば、起動の表示から比べる。ほかは、最初のプロンプトから比べる。
// - 枠の中の `lrex:/…$ <行>` を、打つ行として読む（プロンプトはカレントディレクトリの `/` で始まるので、
//   `lrex: <文>` の形のエラーの文とは見分けられる）。最後の行の後に出る、次のプロンプトは比べない。次のプロンプトは、
//   OS の `path_cwd` から作った 1 行として、出力の終わりにあることを確かめてから除く（Codex T4-m01）。
// - 枠の直前の行の `<!-- manual-test: dip=<値> led=<値> -->` は、起動の後に DIP スイッチを置く値と、枠の後の LED の値。
// - 確かめずに通すことが無いように、書き方の誤りは失敗にする（Codex T4-M03・E1-M01・A1-M01・A1-M02・I1-M01）。Markdown の
//   すべてを読む部品は使わず、マニュアルの書き方を、ここで正しく読める狭い形に限る（AD-34）:
//   - 行は、CommonMark と同じく LF・CRLF・CR で分ける。
//   - 枠は、行の全体がちょうど ```` ```console ```` か ```` ```text ```` で始め、ちょうど ```` ``` ```` で閉じる（終わりは
//     CommonMark の決まりで見つける。`console` の枠の中の `~~~` などは出力）。閉じない枠は誤り。`text` の枠の中にも、
//     `console` の枠の始まりらしい行を書かない。
//   - 枠の外では、3 つ以上の ` か ~ を含む行を、ほかに書かない。`<!--` を含む行と、字下げ 0〜3 で `<` から始まる行は、
//     注の行だけ。
//   - 注は、`dip`・`led` の片方か両方を 1 回ずつ、空白 1 つで区切り、0〜255 の 10 進（先頭の 0 なし）で書き、次の行が
//     `console` の枠の始まりであること。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Kernel } from './kernel';
import { LrexMachine, PROMPT, hostFsWith, lf } from './machine';

const ROOTFS = readFileSync(new URL('../../build/rootfs.json', import.meta.url), 'utf8');
const MANUAL = readFileSync(new URL('../../docs/manual.md', import.meta.url), 'utf8');

/** プロンプトと、打つ行 */
const PROMPT_LINE = /^lrex:(\/[^$]*)\$ (.+)$/;
/** `console` の枠の始まりらしい行（`text` の枠の中で見つけたら、失敗にする） */
const CONSOLE_LIKE = /^\s*(`{3,}|~{3,})\s*console/;
/** 3 つ以上の ` か ~ の並び（枠の外では、枠の始まりの行のほかに書かない） */
const FENCE_RUN = /`{3,}|~{3,}/;
/** 注の行 */
const NOTE_LINE = /^<!-- manual-test: (.+) -->$/;

/** ``` で始まった枠を閉じる行か（CommonMark: 字下げ 0〜3、3 つ以上の `、後ろは空白だけ） */
function closes(line: string): boolean {
  return /^ {0,3}`{3,}[ \t]*$/.test(line);
}

interface Example {
  /** 枠の始まりの行（1 から数える） */
  line: number;
  text: string;
  dip?: number;
  led?: number;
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
function withoutNextPrompt(transcript: string, cwd: string): string | undefined {
  const next = `\nlrex:${cwd}$ `;
  return transcript.endsWith(next) ? transcript.slice(0, transcript.length - next.length) : undefined;
}

function examples(markdown: string): Example[] {
  const lines = markdown.split(/\r\n|\r|\n/); // CommonMark の行の終わり（Codex I1-M01）
  const found: Example[] = [];
  /** 注の値（キーは、注の次の行の番号） */
  const notes = new Map<number, { dip?: number; led?: number }>();
  for (let index = 0; index < lines.length; index++) {
    const current = lines[index] ?? '';
    const where = `line ${index + 1}`;
    if (FENCE_RUN.test(current)) {
      if (current !== '```console' && current !== '```text') {
        throw new Error(`${where}: start a block with exactly \`\`\`console or \`\`\`text, and write no other fences`);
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
      if (current === '```console') {
        found.push({ line: index + 1, text: lines.slice(index + 1, end).join('\n'), ...notes.get(index) });
      } else {
        const hidden = lines.slice(index + 1, end).findIndex((text) => CONSOLE_LIKE.test(text));
        if (hidden >= 0) {
          throw new Error(`line ${index + 2 + hidden}: a console block inside a text block`);
        }
      }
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

const EXAMPLES = examples(MANUAL);

describe('マニュアルの例の読み方（examples）', () => {
  const block = ['```console', 'lrex:/$ pwd', '/', '```'];
  const read = (...lines: string[]) => examples(lines.join('\n'));

  it('正しい書き方を読む', () => {
    expect(read('text', ...block)).toEqual([{ line: 2, text: 'lrex:/$ pwd\n/' }]);
    expect(read('<!-- manual-test: dip=0 led=255 -->', ...block)).toEqual([{ line: 2, text: 'lrex:/$ pwd\n/', dip: 0, led: 255 }]);
    expect(read('<!-- manual-test: led=5 -->', ...block)).toEqual([{ line: 2, text: 'lrex:/$ pwd\n/', led: 5 }]);
    expect(read('```text', 'lrex:/$ x', '```', ...block)).toHaveLength(1); // ほかの言語の枠は読まない
  });

  it('枠の中の ~~~ や、後ろに文字のある ``` は、出力として読む（Codex E1-M01）', () => {
    expect(read('```console', 'lrex:/$ echo ~~~', '~~~', '```')).toEqual([{ line: 1, text: 'lrex:/$ echo ~~~\n~~~' }]);
    expect(read('```console', 'lrex:/$ x', '```x', '~~~~ ', '```')).toEqual([{ line: 1, text: 'lrex:/$ x\n```x\n~~~~ ' }]);
  });

  it('行は LF・CRLF・CR で分ける（Codex I1-M01）', () => {
    // CR で閉じた text の枠の後の console の枠も、確かめる
    expect(examples(['```text', '```\r```console', 'lrex:/$ pwd', 'WRONG', '```', ...block].join('\n'))).toEqual([
      { line: 3, text: 'lrex:/$ pwd\nWRONG' },
      { line: 7, text: 'lrex:/$ pwd\n/' },
    ]);
    expect(examples(block.join('\r\n'))).toEqual([{ line: 1, text: 'lrex:/$ pwd\n/' }]);
    expect(examples(block.join('\r'))).toEqual([{ line: 1, text: 'lrex:/$ pwd\n/' }]);
    // CR の後の <pre> は HTML のかたまりの始まり
    expect(() => examples(['x\r<pre>', ...block, 'x\r</pre>'].join('\n'))).toThrow();
  });

  it('text の枠の中は読まない', () => {
    expect(read('```text', '~~~', '<!-- todo', '<pre>', '```x', '```', ...block)).toHaveLength(1);
  });

  it.each([
    ['後ろに空白のある始まり', ['```console ', 'lrex:/$ pwd', 'WRONG', '```']],
    ['後ろに語のある始まり', ['```console x', 'lrex:/$ pwd', '/', '```']],
    ['字下げした始まり', ['  ```console', 'lrex:/$ pwd', '/', '```']],
    ['4 つ字下げした始まり', ['    ```console', 'lrex:/$ pwd', '/', '```']],
    ['~ の始まり', ['~~~console', 'lrex:/$ pwd', '/', '~~~']],
    ['4 つの ` の始まり', ['````console', 'lrex:/$ pwd', '/', '````']],
    ['console で始まるほかの言語の名前', ['```consolefoo', 'x', '```']],
    ['ほかの言語の名前', ['```sh', 'x', '```']],
    ['言語の名前の無い枠', ['```', 'x', '```']],
    ['~ の text の枠', ['~~~text', 'x', '~~~']],
    ['4 つの ` の text の枠', ['````text', 'x', '````']],
    ['引用の中の枠（Codex A1-M01）', ['> ```console', '> lrex:/$ pwd', '> WRONG', '> ```']],
    ['リストの中の枠', ['- ```console', '  lrex:/$ pwd', '  WRONG', '  ```']],
    ['行の途中の ```', ['説明 ```console``` の書き方']],
    ['閉じていない', ['```console', 'lrex:/$ pwd', '/']],
    ['後ろに空白のある終わり', ['```console', 'lrex:/$ pwd', '/', '``` ', 'text', '```']],
    ['4 つの ` の終わり', ['```console', 'lrex:/$ pwd', '/', '````']],
    ['字下げした終わり', ['```console', 'lrex:/$ pwd', '/', '  ```']],
    ['閉じていない text の枠', ['```text', 'a']],
    ['text の枠の中の console の枠', ['```text', 'a', '~~~console', 'lrex:/$ pwd', '~~~', '```']],
    ['HTML のかたまりの中の枠（Codex A1-M01）', ['<pre>', ...block, '</pre>']],
    ['値が数でない', ['<!-- manual-test: led=wrong -->', ...block]],
    ['値が 255 を超える', ['<!-- manual-test: led=256 -->', ...block]],
    ['値に先頭の 0', ['<!-- manual-test: dip=05 -->', ...block]],
    ['値に符号', ['<!-- manual-test: dip=-1 -->', ...block]],
    ['名前の重複', ['<!-- manual-test: dip=1 dip=2 -->', ...block]],
    ['知らない名前', ['<!-- manual-test: dip=1 leds=2 -->', ...block]],
    ['空白 2 つ', ['<!-- manual-test: dip=1  led=2 -->', ...block]],
    ['中身が無い', ['<!-- manual-test: -->', ...block]],
    ['形の違う注', ['<!--manual-test: led=5-->', ...block]],
    ['複数の行の注', ['<!--', 'manual-test: led=wrong -->', ...block]],
    ['行の途中の注', ['text <!-- manual-test: led=wrong -->', ...block]],
    ['名前を書き誤った注', ['<!-- manual_test: led=5 -->', ...block]],
    ['注でないコメント', ['<!-- todo -->', 'text']],
    ['` で囲んだ注', ['注は `<!-- manual-test: led=wrong -->` と書く', ...block]],
    ['エスケープした ` の後の注（Codex A1-M02）', ['説明 \\`x <!-- manual-test: led=6 --> `', ...block]],
    ['複数の行にわたるコードの中のコメント', ['説明 `a', '<!-- b`', ...block]],
    ['1 行に 2 つの注', ['<!-- manual-test: led=5 --> <!-- manual-test: dip=1 -->', ...block]],
    ['注と枠の間の空行', ['<!-- manual-test: led=5 -->', '', ...block]],
    ['枠の無い注', ['<!-- manual-test: led=5 -->', 'text']],
    ['注の後が text の枠', ['<!-- manual-test: led=5 -->', '```text', 'a', '```']],
  ])('%s は失敗にする', (_, lines) => {
    expect(() => read(...lines)).toThrow();
  });
});

describe('次のプロンプトの除き方（withoutNextPrompt）', () => {
  it('終わりの 1 行がプロンプトのときだけ除く。改行で終わらない出力の一部を除かない', () => {
    expect(withoutNextPrompt('lrex:/$ pwd\n/\nlrex:/$ ', '/')).toBe('lrex:/$ pwd\n/');
    expect(withoutNextPrompt('lrex:/$ cd /home\nlrex:/home$ ', '/home')).toBe('lrex:/$ cd /home');
    // Codex T4-m01 の例: ファイルの中身「good\nlrex:/oops」の後にプロンプトが続く
    expect(withoutNextPrompt('lrex:/$ cat /home/x\ngood\nlrex:/oopslrex:/$ ', '/')).toBeUndefined();
    expect(withoutNextPrompt('lrex:/$ cd /home\nlrex:/home$ ', '/')).toBeUndefined();
    expect(withoutNextPrompt('lrex:/$ ', '/')).toBeUndefined();
  });
});

describe('操作マニュアル（docs/manual.md）の console の例', () => {
  it('例が 1 つ以上あり、どれも打つ行を持つ', () => {
    expect(EXAMPLES.length).toBeGreaterThan(0);
    for (const { text } of EXAMPLES) {
      expect(text.split('\n').some((line) => PROMPT_LINE.test(line))).toBe(true);
    }
  });

  it.each(EXAMPLES)('$line 行目の例', ({ text, dip, led }) => {
    const machine = new LrexMachine({ hostFs: hostFsWith(ROOTFS) });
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
  });
});
