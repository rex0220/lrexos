// 操作マニュアル（docs/manual.md）の `console` の枠の例を、初期 FS（build/rootfs.json）で起動した OS に打って、
// 出力が枠と同じことを確かめる（docs/architecture.md の AD-34。Phase 4 Step 5）。
//
// 枠の読み方と打ち方は、ガイドのテスト（guide.test.ts。AD-41）と共に使うので、tests/z80/examples.ts にある。読み方と、
// 次のプロンプトの除き方のテストは、ここに置く。マニュアルに書ける枠は、`console` と `text` だけ。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PROMPT_LINE, checkExample, examples as readExamples, withoutNextPrompt } from './examples';
import type { Example } from './examples';
import { LrexMachine, hostFsWith } from './machine';

const ROOTFS = readFileSync(new URL('../../build/rootfs.json', import.meta.url), 'utf8');
const MANUAL = readFileSync(new URL('../../docs/manual.md', import.meta.url), 'utf8');

/** マニュアルの例（枠の言語の名前は、`console` と `text` だけ） */
const examples = (markdown: string): Example[] => readExamples(markdown, ['text']);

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

  it.each(EXAMPLES)('$line 行目の例', (example) => {
    checkExample(new LrexMachine({ hostFs: hostFsWith(ROOTFS) }), example);
  });
});
