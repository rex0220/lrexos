// 要件 TST-02 の 12 項目とテストの対応表（docs/architecture.md の付録 D。AD-38。Phase 6 Step 1）を見張る。
//
// 表は人が書く。ここで確かめるのは、表が古くならないことだけ: 12 項目のどれにも行があり、書いたファイルとテストの
// 名前が実在すること（名前を変えたり消したりしたら、表も直す）。表のテストが条件を確かめているかは、レビューで見る。
// `z80-lens/` で始まるパスは、external/z80-lens（CI では z80-lens.ref の SHA。AD-17）を見る。
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));

interface Row {
  readonly item: number;
  readonly condition: string;
  readonly tests: readonly { readonly file: string; readonly names: readonly string[] }[];
}

/** 対応表の見出しの行（付録 D には、足したテストの表もある）。 */
const HEADER = '| 番号 | 条件 | テスト |';

/** 付録 D の節の、対応表の行。「\|」は、表の中の「|」。形の違う行は例外にする。 */
function rowsOf(markdown: string): Row[] {
  const start = markdown.indexOf('\n## 付録 D. ');
  if (start < 0) {
    throw new Error('付録 D がありません');
  }
  const next = markdown.indexOf('\n## ', start + 1);
  const section = markdown.slice(start, next < 0 ? undefined : next).split('\n');
  const header = section.indexOf(HEADER);
  if (header < 0 || section.lastIndexOf(HEADER) !== header) {
    throw new Error('付録 D の対応表が、ちょうど 1 つではありません');
  }
  const body = section.slice(header + 2);
  const end = body.findIndex((line) => !line.startsWith('|'));
  return body.slice(0, end < 0 ? undefined : end).map((line) => {
    const cells = line.split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim().replaceAll('\\|', '|'));
    const [item = '', condition = '', tests = ''] = cells;
    const refs = [...tests.matchAll(/`([^`]+)`((?:「[^」]+」)+)/g)].map((match) => ({
      file: match[1] ?? '',
      names: [...(match[2] ?? '').matchAll(/「([^」]+)」/g)].map((name) => name[1] ?? ''),
    }));
    // 読めたものを並べ直すと元に戻る = 名前の無いパスや、読み落とした文が無い
    const written = refs.map(({ file, names }) => `\`${file}\`${names.map((name) => `「${name}」`).join('')}`).join('、');
    if (cells.length !== 3 || !/^([1-9]|1[0-2])$/.test(item) || condition === '' || refs.length === 0 || written !== tests) {
      throw new Error(`表の行の形が違います: ${line}`);
    }
    return { item: Number(item), condition, tests: refs };
  });
}

/** 注釈だけの行を除いた行 */
function codeLines(source: string): string[] {
  return source.split('\n').filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line));
}

/**
 * 止めたテスト（it.skip・describe.skip・it.skip.each・it.todo など）と、ほかを止める it.only の行。
 * 囲む describe や、何行にもわたる each の始まりで止めたものは、名前の行だけでは分からないので、
 * 表のファイルには、1 つも無いことにする（Codex 6R1-m01）。
 */
function stopped(source: string): string[] {
  return codeLines(source).filter((line) =>
    /(?<![.\w])(?:describe|it|test|suite)(?:\.\w+)*\.(?:skip|skipIf|runIf|todo|only|fails)\b/.test(line),
  );
}

/**
 * その名前のテストが、ファイルにあるか（注釈の中の名前は数えない。Codex 6C-m02）。
 * TypeScript では、describe・it（と、その each）の名前の始まり。C では、TEST(名前) と RUN(名前) の両方。
 */
function hasName(source: string, file: string, name: string): boolean {
  const lines = codeLines(source);
  if (file.endsWith('.c')) {
    return lines.includes(`TEST(${name})`) && lines.some((line) => line.trim() === `RUN(${name});`);
  }
  // describe('…・it('…・it.each(表)('…。表が何行にもわたるときは、「])('…」か「)('…」の行
  const before = /(?:^|\s)(?:describe|it)(?:\.each\(.*\))?\($|^\s*\]?\)\($/;
  return lines.some((line) => {
    const at = line.indexOf(`'${name}`);
    return at >= 0 && before.test(line.slice(0, at));
  });
}

describe('TST-02 の対応表（docs/architecture.md の付録 D。要件 TST-02）', () => {
  const rows = rowsOf(readFileSync(`${root}docs/architecture.md`, 'utf8'));

  it('12 項目のどれにも行があり、番号の順に並ぶ', () => {
    const items = rows.map((row) => row.item);
    expect([...new Set(items)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(items).toEqual([...items].sort((a, b) => a - b));
  });

  it.each(rows)('$item: $condition', ({ tests }) => {
    for (const { file, names } of tests) {
      const path = `${root}${file.replace(/^z80-lens\//, 'external/z80-lens/')}`;
      expect(existsSync(path), `${file} がありません`).toBe(true);
      const source = readFileSync(path, 'utf8');
      expect(stopped(source), `${file} に、止めたテストがあります`).toEqual([]);
      for (const name of names) {
        expect(hasName(source, file, name), `${file} に「${name}」で始まるテストがありません`).toBe(true);
      }
    }
  });
});

describe('テストの名前の見つけ方（Codex 6C-m02）', () => {
  it.each([
    ["describe('x の動き', () => {", true],
    ["  it('x の動き', () => {", true],
    ["  it.each([1, 2])('x の動き %i', (n) => {", true],
    ["  it.each(of(OS, 'c'))('x の動き', (n) => {", true],
    ["  ])('x の動き: %s', (n) => {", true],
    ["  )('x の動き', (n) => {", true],
    ["  // it('x の動き', () => {", false],
    [" * it('x の動き', () => {", false],
    ["/* it('x の動き', () => {", false],
    ["  it.skip('x の動き', () => {", false],
    ["  submit('x の動き');", false],
    ["  expect(run('x の動き')).toBe(0);", false],
    ["    'x の動き',", false],
    ["  it('y と x の動き', () => {", false],
  ])('TypeScript: %s → %s', (line, found) => {
    expect(hasName(`import a from 'b';\n${line}\n`, 'a.test.ts', 'x の動き')).toBe(found);
  });

  it.each([
    ["  it('x', () => {", false],
    ["  it.each([", false],
    ["describe.each(GUIDES)('x', () => {", false],
    ["  // it.skip('x', () => {", false],
    ['  bios_test_fs_inject(cases[index].skip);', false],
    ["  submit.skip('x');", false],
    ["  it.skip('x', () => {", true],
    ['  it.skip.each([', true],
    ['  it.each.skip([', true],
    ["describe.skip('x', () => {", true],
    ["describe.concurrent.skip('x', () => {", true],
    ["  it.skipIf(isRoot)('x', () => {", true],
    ["  it.runIf(isRoot)('x', () => {", true],
    ["  it.todo('x');", true],
    ["  it.only('x', () => {", true],
    ["  it.fails('x', () => {", true],
    ["  test.skip('x', () => {", true],
  ])('止めたテスト: %s → %s', (line, found) => {
    expect(stopped(`import a from 'b';\n${line}\n`)).toEqual(found ? [line] : []);
  });

  it.each([
    ['TEST と RUN がある', 'TEST(some_case)\n{\n}\n    RUN(some_case);\n', true],
    ['RUN が無い', 'TEST(some_case)\n{\n}\n', false],
    ['RUN が注釈の中', 'TEST(some_case)\n{\n}\n    // RUN(some_case);\n', false],
    ['TEST が無い', '    RUN(some_case);\n', false],
    ['名前の一部だけが同じ', 'TEST(some_case_2)\n{\n}\n    RUN(some_case_2);\n', false],
    ['注釈だけ', '/* some_case */\n', false],
  ])('C: %s', (_label, source, found) => {
    expect(hasName(source, 'a.c', 'some_case')).toBe(found);
  });
});

describe('表の読み方', () => {
  const table = (row: string) =>
    `# x\n\n## 付録 D. 対応\n\n| 項目 | 足りなかったもの |\n|---|---|\n| 1・2 | x |\n\n${HEADER}\n|---|---|---|\n${row}\n\n| c |\n\n## 変更履歴\n\n| a | b |\n`;

  it('番号・条件・テストのファイルと名前を読む。前と後ろの、ほかの表は読まない', () => {
    expect(rowsOf(table('| 11 | 条件 | `tests/a.test.ts`「a \\| b」「c」、`z80-lens/tests/b.test.ts`「d」 |'))).toEqual([
      {
        item: 11,
        condition: '条件',
        tests: [
          { file: 'tests/a.test.ts', names: ['a | b', 'c'] },
          { file: 'z80-lens/tests/b.test.ts', names: ['d'] },
        ],
      },
    ]);
  });

  it.each([
    ['名前の無いパス', '| 1 | 条件 | `tests/a.test.ts` |'],
    ['名前のあるパスと、無いパス', '| 1 | 条件 | `tests/a.test.ts`「a」、`tests/b.test.ts` |'],
    ['テストが無い', '| 1 | 条件 | |'],
    ['条件が無い', '| 1 | | `tests/a.test.ts`「a」 |'],
    ['0 番', '| 0 | 条件 | `tests/a.test.ts`「a」 |'],
    ['13 番', '| 13 | 条件 | `tests/a.test.ts`「a」 |'],
    ['列が多い', '| 1 | 条件 | `tests/a.test.ts`「a」 | x |'],
  ])('形の違う行は誤りにする: %s', (_label, row) => {
    expect(() => rowsOf(table(row))).toThrow('表の行の形が違います');
  });

  it('付録 D か対応表が無ければ、また、対応表が 2 つあれば、誤りにする', () => {
    expect(() => rowsOf('# x\n')).toThrow('付録 D がありません');
    expect(() => rowsOf('# x\n\n## 付録 D. 対応\n\n| a |\n')).toThrow('ちょうど 1 つではありません');
    expect(() => rowsOf(table(`| 1 | 条件 | \`tests/a.test.ts\`「a」 |\n\n${HEADER}`))).toThrow('ちょうど 1 つではありません');
  });
});
