// make dist のテスト（docs/architecture.md の AD-35・6.1。要件 REL-04。Z80-Lens の設計書 S4b-3）。
//
// 作業コピーの追跡しているファイルと、追跡していない（.gitignore に無い）ファイルを、OS の一時のディレクトリの下に
// 新しく作る置き場所に写し、新しい git のリポジトリとしてコミットしてから、そこで make dist を動かす（手元の作業
// コピーにコミットしていない変更があっても動かせる。本物の build/dist/ は作らない）。置き場所をリポジトリの外に
// 置くのは、git が外側のリポジトリを見ないようにするため。git と make は、git がリポジトリを選ぶ環境の変数（GIT_ で
// 始まるもの）を除いて動かし、新しいリポジトリの最上位が置き場所であることを確かめてから使う（親の GIT_DIR などで
// 本物のリポジトリを操作しないため。Codex D1-C02）。失敗の場合は、1 つずつ別のリポジトリで動かす。make dist の
// 一時のディレクトリは、TMPDIR で、実行ごとの空のディレクトリに向け、終わった後に空であることを確かめる。
// SDCC 4.6.0 が要る（作る場合は、1 回に数秒かかる）。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { DIST_FILES, MANIFEST_NAME } from '../../tools/manifest.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const base = mkdtempSync(join(tmpdir(), 'lrexos-dist-test-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** 利用者の git の設定（署名・フック・名前の無いこと）に左右されないための設定。 */
const GIT_CONFIG = [
  '-c', 'user.name=lrexos-test',
  '-c', 'user.email=test@example.invalid',
  '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null',
];

/**
 * 子のプロセスの環境: git がリポジトリを選ぶ環境の変数（GIT_DIR・GIT_WORK_TREE・GIT_INDEX_FILE など、GIT_ で
 * 始まるもの）と、外側の make の設定を除き、extra を足す（Codex D1-C02）。
 */
function environment(extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith('GIT_') && !['MAKEFLAGS', 'MFLAGS', 'MAKELEVEL', 'MAKEOVERRIDES'].includes(name)) {
      env[name] = value;
    }
  }
  return { ...env, ...extra };
}

function git(cwd: string, args: readonly string[]): string {
  const run = spawnSync('git', [...GIT_CONFIG, ...args], { cwd, encoding: 'utf8', env: environment() });
  if (run.status !== 0) {
    throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
  }
  return run.stdout;
}

/** 写すファイル: 作業コピーの、追跡しているものと、追跡していない（.gitignore に無い）もの。 */
const SOURCES = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  .split('\0')
  .filter((path) => path !== '' && existsSync(join(root, path)));

let serial = 0;

/** 作業コピーを写して、新しいリポジトリにコミットする（commit が false なら、git のリポジトリにしない）。 */
function makeRepo(commit = true): string {
  const repo = join(base, `repo${serial++}`);
  for (const path of SOURCES) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    copyFileSync(join(root, path), join(repo, path));
  }
  if (commit) {
    git(repo, ['init', '-q']);
    // 操作するのが、ここに作ったリポジトリであることを確かめてから、加えてコミットする
    const top = git(repo, ['rev-parse', '--show-toplevel']).trim();
    if (realpathSync(top) !== realpathSync(repo)) {
      throw new Error(`git works on ${top}, not on ${repo}`);
    }
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'test']);
  }
  return repo;
}

interface DistRun {
  readonly status: number | null;
  readonly output: string;
  /** この実行の TMPDIR（make dist の一時のディレクトリの置き場所）。 */
  readonly temp: string;
}

function makeDist(repo: string, options: { args?: readonly string[]; env?: Readonly<Record<string, string>> } = {}): DistRun {
  const temp = mkdtempSync(join(base, 'tmpdir-'));
  const run = spawnSync('make', ['--no-print-directory', 'dist', ...(options.args ?? [])], {
    cwd: repo,
    encoding: 'utf8',
    env: environment({ TMPDIR: temp, ...options.env }),
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}`, temp };
}

/** build/dist/ の中身（名前 → バイト列）。 */
function readDist(repo: string): Map<string, Buffer> {
  const dir = join(repo, 'build/dist');
  return new Map(readdirSync(dir).sort().map((name) => [name, readFileSync(join(dir, name))]));
}

/** 失敗したときの後始末: build/dist/ も、一時のディレクトリも残らない。 */
function expectCleanFailure(repo: string, run: DistRun, message: string): void {
  expect(run.status, run.output).toBe(2);
  expect(run.output).toContain(`dist: ${message}`);
  expect(existsSync(join(repo, 'build/dist'))).toBe(false);
  expect(readdirSync(run.temp)).toEqual([]);
}

/** 前の build/dist/ を置く（失敗しても、消えること）。 */
function oldDist(repo: string): void {
  mkdirSync(join(repo, 'build/dist'), { recursive: true });
  writeFileSync(join(repo, 'build/dist/old.txt'), 'old');
}

/** PATH の先に置く、プログラムの置き場所を作る（name → シェルのスクリプト）。 */
function fakeBin(scripts: Readonly<Record<string, string>>): string {
  const bin = mkdtempSync(join(base, 'bin-'));
  for (const [name, body] of Object.entries(scripts)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  return bin;
}

function sha256(content: Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

function quote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

describe('作る（AD-35。要件 REL-04）', () => {
  it('2 回作った 5 つのファイルがバイトで同じ。前の build/・obj/ と、上書きの変数を使わない', () => {
    const repo = makeRepo();
    const commit = git(repo, ['rev-parse', 'HEAD']).trim();
    const first = makeDist(repo);
    expect(first.status, first.output).toBe(0);
    expect(first.output).toContain(`build/dist/${MANIFEST_NAME}: lrexos `);
    expect(readdirSync(first.temp)).toEqual([]);
    const a = readDist(repo);
    expect([...a.keys()]).toEqual([...DIST_FILES, MANIFEST_NAME].sort());

    // 前のビルドの成果物（.gitignore のもの）を、壊れた中身で置く。作業コピーの変更には数えない
    mkdirSync(join(repo, 'build/bin'), { recursive: true });
    writeFileSync(join(repo, 'build/lrexos.ihx'), 'stale\n');
    writeFileSync(join(repo, 'build/rootfs.json'), 'stale\n');
    mkdirSync(join(repo, 'obj'), { recursive: true });
    writeFileSync(join(repo, 'include/lrexos/version.h'), '#error stale\n');
    const second = makeDist(repo, {
      args: [
        'ROOTFS_DIR=nosuch',
        'OBJ=o2',
        'BUILD=b2',
        'APP_C=commands/hello.c',
        'SDCC=nosuch-sdcc',
        // AD-35 が override で固定するもの（Codex D1-C01・D1-M01）
        'DIST_DIR=docs',
        'DIST_FILES=README.md',
        'SDCC_REQUIRED=4.5.0',
      ],
      env: { ROOTFS_DIR: 'nosuch', OBJ: 'o3', BUILD: 'b3', VERSION: '9.9.9', DIST_DIR: 'docs', SDCC_REQUIRED: '4.5.0' },
    });
    expect(second.status, second.output).toBe(0);
    expect(existsSync(join(repo, 'docs/architecture.md'))).toBe(true);
    expect(readdirSync(second.temp)).toEqual([]);
    const b = readDist(repo);
    expect([...b.keys()]).toEqual([...a.keys()]);
    for (const [name, content] of a) {
      expect(b.get(name)?.equals(content), name).toBe(true);
    }
    // 作業コピーは、変わっていない（build/dist/ は .gitignore の中）
    expect(git(repo, ['status', '--porcelain', '--untracked-files=all'])).toBe('');

    // マニフェストの形
    const text = a.get(MANIFEST_NAME)?.toString('utf8') ?? '';
    const manifest = JSON.parse(text) as Record<string, unknown>;
    expect(text).toBe(`${JSON.stringify(manifest, null, 2)}\n`);
    expect(Object.keys(manifest)).toEqual(['name', 'version', 'commit', 'sdcc', 'files']);
    expect(manifest).toEqual({
      name: 'lrexos',
      version: readFileSync(join(repo, 'VERSION'), 'utf8').trim(),
      commit,
      sdcc: '4.6.0',
      files: DIST_FILES.map((path) => {
        const content = a.get(path) ?? Buffer.alloc(0);
        return { path, size: content.length, sha256: sha256(content) };
      }),
    });

    // 4 つのファイルは、作業コピーの make all の成果物と同じ（npm test の前に作る）
    const built: Record<string, string> = {
      LICENSE: 'LICENSE',
      'lrexos.ihx': 'build/lrexos.ihx',
      'lrexos.noi': 'build/lrexos.noi',
      'rootfs.json': 'build/rootfs.json',
    };
    for (const [name, path] of Object.entries(built)) {
      expect(a.get(name)?.equals(readFileSync(join(root, path))), name).toBe(true);
    }
  });

  it('make -n dist は、何も動かさない（前の build/dist/ も消さない）', () => {
    const repo = makeRepo();
    oldDist(repo);
    const run = spawnSync('make', ['--no-print-directory', '-n', 'dist'], { cwd: repo, encoding: 'utf8', env: environment() });
    expect(run.status, run.stderr).toBe(0);
    expect(readFileSync(join(repo, 'build/dist/old.txt'), 'utf8')).toBe('old');
  });
});

describe('作る前の失敗（make は 2 を返す。build/dist/ と一時のディレクトリを残さない）', () => {
  it.each<[string, (repo: string) => void]>([
    ['追跡しているファイルの変更', (repo) => appendFileSync(join(repo, 'README.md'), 'x')],
    ['追跡しているファイルを消した', (repo) => rmSync(join(repo, 'README.md'))],
    ['index にだけ加えた変更', (repo) => {
      appendFileSync(join(repo, 'README.md'), 'x');
      git(repo, ['add', 'README.md']);
    }],
    ['追跡していないファイル', (repo) => writeFileSync(join(repo, 'new.txt'), 'x')],
    ['追跡していないディレクトリの中のファイル', (repo) => {
      mkdirSync(join(repo, 'newdir/sub'), { recursive: true });
      writeFileSync(join(repo, 'newdir/sub/a'), '');
    }],
  ])('%s', (_, change) => {
    const repo = makeRepo();
    change(repo);
    oldDist(repo);
    const run = makeDist(repo);
    expectCleanFailure(repo, run, 'コミットしていない変更があります');
  });

  it('親の環境の GIT_DIR・GIT_WORK_TREE・GIT_INDEX_FILE を、git にも make にも渡さない（Codex D1-C02）', () => {
    // 本物のリポジトリの代わりに、おとりのリポジトリを指しておく（隔離が崩れても、本物には触らない）
    const decoy = join(base, `decoy${serial++}`);
    mkdirSync(decoy);
    git(decoy, ['init', '-q']);
    writeFileSync(join(decoy, 'a.txt'), 'a');
    git(decoy, ['add', 'a.txt']);
    git(decoy, ['commit', '-q', '-m', 'decoy']);
    const head = git(decoy, ['rev-parse', 'HEAD']).trim();
    const names = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'] as const;
    const saved = names.map((name) => process.env[name]);
    process.env.GIT_DIR = join(decoy, '.git');
    process.env.GIT_WORK_TREE = decoy;
    process.env.GIT_INDEX_FILE = join(decoy, '.git/index');
    try {
      const repo = makeRepo();
      expect(realpathSync(git(repo, ['rev-parse', '--show-toplevel']).trim())).toBe(realpathSync(repo));
      // make の git が、おとりを見ると、おとりの作業コピーは変わっていないので、作り始めてしまう
      writeFileSync(join(repo, 'new.txt'), 'x');
      oldDist(repo);
      const run = makeDist(repo);
      expectCleanFailure(repo, run, 'コミットしていない変更があります');
    } finally {
      names.forEach((name, index) => {
        const value = saved[index];
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      });
    }
    expect(git(decoy, ['rev-parse', 'HEAD']).trim()).toBe(head);
    expect(git(decoy, ['status', '--porcelain', '--untracked-files=all'])).toBe('');
  });

  it('git のリポジトリでない', () => {
    const plain = makeRepo(false);
    oldDist(plain);
    const run = makeDist(plain, { env: { GIT_CEILING_DIRECTORIES: base } });
    expectCleanFailure(plain, run, 'git で HEAD のコミットを読めません');
  });

  it('コミットが 1 つも無いリポジトリ', () => {
    const empty = makeRepo(false);
    git(empty, ['init', '-q']);
    oldDist(empty);
    const run = makeDist(empty, { env: { GIT_CEILING_DIRECTORIES: base } });
    expectCleanFailure(empty, run, 'git で HEAD のコミットを読めません');
  });

  it('SDCC の版が違う（一時のディレクトリの make all が確かめる。外側の make は確かめない）', () => {
    const repo = makeRepo();
    const bin = fakeBin({ sdcc: 'echo "SDCC : z80 TD- 4.5.0 #1 (Linux)"' });
    oldDist(repo);
    const run = makeDist(repo, { env: { PATH: `${bin}:${process.env.PATH ?? ''}` } });
    expect(run.output).toContain('SDCC 4.6.0 が要ります（見つかった版: 4.5.0）');
    expectCleanFailure(repo, run, '一時のディレクトリの make all が失敗しました');
  });
});

describe('作った後の失敗（make は 2 を返す。build/dist/ と一時のディレクトリを残さない）', () => {
  /**
   * PATH の先に置く node: tools/fs-image.ts を動かす前に、action をしてから、本物の node を動かす（中の make all は、
   * 環境を空にして動くので、パスは書き込んでおく）。
   */
  function nodeThat(action: string): string {
    return fakeBin({
      node: [`if [ "$1" = tools/fs-image.ts ]; then ${action} || exit 99; fi`, `exec ${quote(process.execPath)} "$@"`].join('\n'),
    });
  }

  it('作っている間に HEAD が変わった', () => {
    const repo = makeRepo();
    const commit = ['git', '-C', quote(repo), ...GIT_CONFIG.map(quote), 'commit', '-q', '--allow-empty', '-m', 'during'].join(' ');
    const bin = nodeThat(`${commit} >/dev/null 2>&1`);
    oldDist(repo);
    const run = makeDist(repo, { env: { PATH: `${bin}:${process.env.PATH ?? ''}` } });
    expectCleanFailure(repo, run, '作っている間に HEAD が変わりました');
  });

  it('作っている間に作業コピーが変わった', () => {
    const repo = makeRepo();
    const bin = nodeThat(`: > ${quote(join(repo, 'during.txt'))}`);
    oldDist(repo);
    const run = makeDist(repo, { env: { PATH: `${bin}:${process.env.PATH ?? ''}` } });
    expectCleanFailure(repo, run, '作っている間に作業コピーが変わりました');
  });

  it('マニフェストを書けない（外側の NODE が失敗する）', () => {
    const repo = makeRepo();
    const bin = fakeBin({ 'failing-node': 'exit 2' });
    oldDist(repo);
    const run = makeDist(repo, { args: [`NODE=${join(bin, 'failing-node')}`] });
    expectCleanFailure(repo, run, 'マニフェストを書けません');
  });

  it('マニフェストを書かずに 0 で終わった（外側の NODE が何もしない）', () => {
    const repo = makeRepo();
    const bin = fakeBin({ 'silent-node': 'exit 0' });
    oldDist(repo);
    const run = makeDist(repo, { args: [`NODE=${join(bin, 'silent-node')}`] });
    expectCleanFailure(repo, run, 'マニフェストがありません');
  });
});

describe('git archive の一覧（AD-35。export-ignore でビルドの入力が欠けない）', () => {
  it('本物のリポジトリの HEAD で、git archive のファイルの一覧が、追跡しているファイルの一覧と同じ', () => {
    const tracked = git(root, ['ls-tree', '-r', '-z', '--name-only', 'HEAD']).split('\0').filter((path) => path !== '');
    const archive = spawnSync('git', ['archive', '--format=tar', 'HEAD'], { cwd: root, maxBuffer: 1 << 28, env: environment() });
    expect(archive.status).toBe(0);
    const list = spawnSync('tar', ['-tf', '-'], { input: archive.stdout, encoding: 'utf8', maxBuffer: 1 << 26 });
    expect(list.status, list.stderr).toBe(0);
    const archived = list.stdout.split('\n').filter((path) => path !== '' && !path.endsWith('/'));
    expect(archived.sort()).toEqual(tracked.sort());
  });

  it('export-ignore・export-subst の属性を持つファイルが無い', () => {
    const tracked = git(root, ['ls-tree', '-r', '-z', '--name-only', 'HEAD']).split('\0').filter((path) => path !== '');
    const run = spawnSync('git', ['check-attr', '-z', '--stdin', 'export-ignore', 'export-subst'], {
      cwd: root,
      env: environment(),
      input: `${tracked.join('\0')}\0`,
      encoding: 'utf8',
    });
    expect(run.status, run.stderr).toBe(0);
    const fields = run.stdout.split('\0');
    const set: string[] = [];
    for (let at = 0; at + 2 < fields.length; at += 3) {
      if (fields[at + 2] !== 'unspecified') {
        set.push(`${fields[at]}: ${fields[at + 1]}=${fields[at + 2]}`);
      }
    }
    expect(set).toEqual([]);
    expect(fields.length).toBe(tracked.length * 2 * 3 + 1);
  });
});
