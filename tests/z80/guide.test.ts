// 2 本のガイド（docs/app-guide.md・docs/os-guide.md）が、今のリポジトリと合っていることを確かめる
// （docs/architecture.md の AD-41。Phase 6 Step 4）。
//
// - アプリのガイドの `c` の枠は、1 つが 1 つのアプリの全体で、1 行目の注釈が `/* <パス>: … */`。枠を取り出し、
//   make apps で作り、/bin に置いた OS に `console` の枠の行を打って、出力が同じことを確かめる。
// - OS のガイドの `diff` の枠は、リポジトリの写し（一時のディレクトリ）に git apply で当て、make kernel check を通し、
//   できた OS に `console` の枠の行を打って確かめる。本物の作業コピーは変えない。
// - どちらのガイドも、リンクの先と、`src/` などの下のパスが実在し、「[<ファイル>](…) の `<名前>`」の名前がその
//   ファイルにあり、「[<文書>](…) の <節>」の節がその文書にあることを確かめる。
// - `sh` と `text` の枠は、動かさない（例外は、アプリの大きさの行。ビルドの出力と比べる）。
//
// 枠の読み方は、操作マニュアルのテストと同じ（tests/z80/examples.ts。AD-34）。SDCC 4.6.0 が要る。
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROMPT_LINE, blocks, checkExample } from './examples';
import type { Block } from './examples';
import { LrexMachine, hostFsWith } from './machine';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string): string => readFileSync(join(root, path), 'utf8');
const ROOTFS = read('build/rootfs.json');
const LANGUAGES = ['text', 'sh', 'c', 'diff'];

const GUIDES = ['docs/app-guide.md', 'docs/os-guide.md'].map((path) => {
  const text = read(path);
  return { path, text, blocks: blocks(text, LANGUAGES) };
});
const [APP, OS] = GUIDES as [(typeof GUIDES)[number], (typeof GUIDES)[number]];
const of = (guide: { blocks: readonly Block[] }, language: string): Block[] =>
  guide.blocks.filter((block) => block.language === language);

const temp = mkdtempSync(join(tmpdir(), 'lrexos-guide-test-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

/** 子のプロセスを動かし、出力を返す。git がリポジトリを選ぶ環境の変数と、外側の make の設定は渡さない（dist.test.ts と同じ）。 */
function run(command: string, args: readonly string[], cwd: string, input?: string): string {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.startsWith('GIT_') && !['MAKEFLAGS', 'MFLAGS', 'MAKELEVEL', 'MAKEOVERRIDES'].includes(name),
    ),
  );
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', env, input, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')}: ${result.stdout}${result.stderr}`);
  }
  return `${result.stdout}${result.stderr}`;
}

/** アプリのガイドの `c` の枠（1 行目の注釈のパスと、ソース） */
const APPS = of(APP, 'c').map(({ line, text }) => {
  const path = /^\/\* (apps\/([a-z0-9]+)\/\2\.c): .+ \*\/$/.exec(text.split('\n')[0] ?? '')?.[1];
  if (path === undefined) {
    throw new Error(`docs/app-guide.md line ${line}: start a c block with /* apps/<name>/<name>.c: ... */`);
  }
  return { path, name: basename(path, '.c'), source: `${text}\n` };
});

describe('アプリのガイド（docs/app-guide.md。AD-41）', () => {
  let output = '';
  beforeAll(() => {
    for (const { path, source } of APPS) {
      mkdirSync(dirname(join(temp, path)), { recursive: true });
      writeFileSync(join(temp, path), source);
    }
    const sources = APPS.map(({ path }) => join(temp, path)).join(' ');
    output = run('make', [`APP_C=${sources}`, `OBJ=${temp}/app-obj`, `BUILD=${temp}/app-build`, 'apps'], root);
  }, 120_000);

  it('c の枠と、行を打つ console の枠がある', () => {
    expect(APPS.map(({ name }) => name)).toEqual(['upper', 'total']);
    expect(of(APP, 'console').length).toBeGreaterThanOrEqual(APPS.length);
    expect(of(APP, 'diff')).toEqual([]);
  });

  it.each(of(APP, 'console'))('$line 行目の例', (example) => {
    expect(example.text.split('\n').some((line) => PROMPT_LINE.test(line))).toBe(true);
    const fs = hostFsWith(ROOTFS);
    for (const { name } of APPS) {
      expect(fs.writeFile(`/bin/${name}`, readFileSync(`${temp}/app-build/bin/${name}.lrx`)).ok).toBe(true);
    }
    checkExample(new LrexMachine({ hostFs: fs }), example);
  });

  it('大きさの行が、ビルドの出力と同じ', () => {
    const report = of(APP, 'text').filter(({ text }) => text.startsWith('build/bin/'));
    expect(report).toHaveLength(1);
    expect(output.replaceAll(`${temp}/app-build/`, 'build/').split('\n')).toContain(report[0]?.text);
  });
});

describe('OS のガイド（docs/os-guide.md。AD-41）', () => {
  const copy = join(temp, 'lrexos');
  beforeAll(() => {
    // 作業コピーの、追跡しているファイルと、追跡していない（.gitignore に無い）ファイルを写す
    const files = run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root).split('\0');
    for (const path of files.filter((name) => name !== '' && existsSync(join(root, name)))) {
      mkdirSync(dirname(join(copy, path)), { recursive: true });
      copyFileSync(join(root, path), join(copy, path));
    }
    for (const { text } of of(OS, 'diff')) {
      run('git', ['apply', '--whitespace=nowarn', '-'], copy, `${text}\n`);
    }
    run('make', ['kernel', 'check'], copy);
  }, 120_000);

  it('diff の枠と、行を打つ console の枠がある', () => {
    expect(of(OS, 'diff')).toHaveLength(1);
    expect(of(OS, 'console').length).toBeGreaterThan(0);
    expect(of(OS, 'c')).toEqual([]);
  });

  it.each(of(OS, 'console'))('$line 行目の例', (example) => {
    expect(example.text.split('\n').some((line) => PROMPT_LINE.test(line))).toBe(true);
    checkExample(new LrexMachine({ hostFs: hostFsWith(ROOTFS), build: pathToFileURL(`${copy}/build/`) }), example);
  });
});

/** ガイドの中の、リポジトリのファイルへの参照。path はリポジトリの最上位から。 */
interface Reference {
  readonly path: string;
  /** 「[<ファイル>](…) の `a`・`b`」の名前 */
  readonly names: readonly string[];
  /** 「[<文書>](….md) の 8.4」の節 */
  readonly section: string | undefined;
}

/** 枠の外の本文から、参照を集める。 */
function references(text: string): Reference[] {
  const prose = text.replace(/^```[a-z]+\n[\s\S]*?^```$/gm, '');
  const links = [...prose.matchAll(/\]\((?!https?:)([^)#]+)\)(?: の ((?:`[^`]+`・?)+)| の (\d+(?:\.\d+)?))?/g)].map((match) => ({
    path: join('docs', match[1] ?? ''),
    names: [...(match[2] ?? '').matchAll(/`([^`]+)`/g)].map((name) => name[1] ?? ''),
    section: match[3],
  }));
  // リンクにしていないパス（`apps/upper/upper.c` は、読む人が作るファイル。`boards/<名前>/` などは形の説明）
  const plain = [...prose.matchAll(/`((?:arch|boards|kernel|fs|shell|include|libc|commands|apps|rootfs|tools|tests|docs)\/[^`]*)`/g)]
    .map((match) => match[1] ?? '')
    .filter((path) => !path.includes('<') && !APPS.some((app) => app.path === path));
  return [...links, ...plain.map((path) => ({ path, names: [], section: undefined }))];
}

describe.each(GUIDES)('$path の参照（AD-41）', ({ path, text }) => {
  const found = references(text);

  it('参照がある', () => {
    expect(found.length).toBeGreaterThan(20);
    expect(found.some(({ section }) => section !== undefined)).toBe(true);
    expect(path === 'docs/app-guide.md' || found.some(({ names }) => names.length > 0)).toBe(true);
  });

  it('ファイル・名前・節が実在する', () => {
    const missing: string[] = [];
    for (const reference of found) {
      if (!existsSync(join(root, reference.path))) {
        missing.push(reference.path);
        continue;
      }
      const source = reference.names.length > 0 || reference.section !== undefined ? read(reference.path) : '';
      for (const name of reference.names) {
        if (!new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(source)) {
          missing.push(`${reference.path}: ${name}`);
        }
      }
      if (reference.section !== undefined && !new RegExp(`^#{2,3} ${reference.section.replace('.', '\\.')}[. ]`, 'm').test(source)) {
        missing.push(`${reference.path}: ${reference.section}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
