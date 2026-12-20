// 操作マニュアル（docs/manual.md）の `console` の枠の例を、初期 FS（build/rootfs.json）で起動した OS に打って、
// 出力が枠と同じことを確かめる（docs/architecture.md の AD-34。Phase 4 Step 5）。
//
// - 枠ごとに、新しく起動する。枠が `LrexOS v` で始まれば、起動の表示から比べる。ほかは、最初のプロンプトから比べる。
// - 枠の中の `lrex:/…$ <行>` を、打つ行として読む（プロンプトはカレントディレクトリの `/` で始まるので、
//   `lrex: <文>` の形のエラーの文とは見分けられる）。最後の行の後に出る、次のプロンプトは比べない。次のプロンプトは、
//   OS の `path_cwd` から作った 1 行として、出力の終わりにあることを確かめてから除く（Codex T4-m01）。
// - 枠の直前の行の `<!-- manual-test: dip=<値> led=<値> -->` は、起動の後に DIP スイッチを置く値と、枠の後の LED の値。
// - 確かめずに通すことが無いように、書き方の誤りは失敗にする（Codex T4-M03）: `console` の枠の始まりは、
//   ちょうど ```` ```console ```` の行（後ろの空白や、ほかの語も認めない）、終わりは、ちょうど ```` ``` ```` の行。
//   注は、`dip`・`led` の片方か両方を 1 回ずつ、0〜255 の 10 進（先頭の 0 なし）で書き、次の行が枠の始まりであること。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Kernel } from './kernel';
import { LrexMachine, PROMPT, hostFsWith, lf } from './machine';

const ROOTFS = readFileSync(new URL('../../build/rootfs.json', import.meta.url), 'utf8');
const MANUAL = readFileSync(new URL('../../docs/manual.md', import.meta.url), 'utf8');

/** プロンプトと、打つ行 */
const PROMPT_LINE = /^lrex:(\/[^$]*)\$ (.+)$/;
/** 枠の始まりらしい行（字下げや、後ろの文字があっても、ここで拾って、ちょうどの形でなければ失敗にする） */
const CONSOLE_LIKE = /^\s*(`{3,}|~{3,})\s*console/;
/** 枠の終わりらしい行 */
const FENCE_LIKE = /^\s*(`{3,}|~{3,})/;
/** 注らしい行 */
const NOTE_LIKE = /^\s*<!--\s*manual-test/;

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
  const lines = markdown.split('\n');
  const found: Example[] = [];
  for (let index = 0; index < lines.length; index++) {
    const current = lines[index] ?? '';
    if (NOTE_LIKE.test(current)) {
      const options = /^<!-- manual-test: (.+) -->$/.exec(current)?.[1];
      if (options === undefined) {
        throw new Error(`line ${index + 1}: bad manual-test note`);
      }
      note(options, index + 1);
      if (lines[index + 1] !== '```console') {
        throw new Error(`line ${index + 1}: a manual-test note must be followed by a console block`);
      }
      continue;
    }
    if (!CONSOLE_LIKE.test(current)) {
      continue;
    }
    if (current !== '```console') {
      throw new Error(`line ${index + 1}: write a console block as exactly \`\`\`console`);
    }
    const end = lines.findIndex((text, at) => at > index && FENCE_LIKE.test(text));
    if (end < 0 || lines[end] !== '```') {
      throw new Error(`the console block at line ${index + 1} is not closed by exactly \`\`\``);
    }
    const options = /^<!-- manual-test: (.+) -->$/.exec(lines[index - 1] ?? '')?.[1];
    const values = options === undefined ? {} : note(options, index);
    found.push({ line: index + 1, text: lines.slice(index + 1, end).join('\n'), ...values });
    index = end;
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

  it.each([
    ['後ろに空白のある始まり', ['```console ', 'lrex:/$ pwd', 'WRONG', '```']],
    ['後ろに語のある始まり', ['```console x', 'lrex:/$ pwd', '/', '```']],
    ['字下げした始まり', ['  ```console', 'lrex:/$ pwd', '/', '```']],
    ['~ の始まり', ['~~~console', 'lrex:/$ pwd', '/', '~~~']],
    ['閉じていない', ['```console', 'lrex:/$ pwd', '/']],
    ['後ろに空白のある終わり', ['```console', 'lrex:/$ pwd', '/', '``` ', 'text', '```']],
    ['値が数でない', ['<!-- manual-test: led=wrong -->', ...block]],
    ['値が 255 を超える', ['<!-- manual-test: led=256 -->', ...block]],
    ['値に先頭の 0', ['<!-- manual-test: dip=05 -->', ...block]],
    ['値に符号', ['<!-- manual-test: dip=-1 -->', ...block]],
    ['名前の重複', ['<!-- manual-test: dip=1 dip=2 -->', ...block]],
    ['知らない名前', ['<!-- manual-test: dip=1 leds=2 -->', ...block]],
    ['空白 2 つ', ['<!-- manual-test: dip=1  led=2 -->', ...block]],
    ['中身が無い', ['<!-- manual-test: -->', ...block]],
    ['形の違う注', ['<!--manual-test: led=5-->', ...block]],
    ['注と枠の間の空行', ['<!-- manual-test: led=5 -->', '', ...block]],
    ['枠の無い注', ['<!-- manual-test: led=5 -->', 'text']],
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
