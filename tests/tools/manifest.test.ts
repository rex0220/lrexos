// tools/manifest.ts のテスト（docs/architecture.md の AD-35。要件 REL-04。Z80-Lens の設計書 S4b-3）。
// 作った置き場所（build/test-manifest-*）に配布物のディレクトリを作り、書く形・各検査の誤りと境界・複数の誤り・
// 終了コード・誤りのときに manifest.json を書かないことを確かめる。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { DIST_FILES, MANIFEST_NAME, SDCC_REQUIRED, buildManifest, checkArguments } from '../../tools/manifest.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
mkdirSync(`${root}build`, { recursive: true });
const work = mkdtempSync(`${root}build/test-manifest-`);
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** root の利用者は、ファイルの権限に関わらず読み書きできる（権限の誤りは起こせない）。 */
const isRoot = process.getuid?.() === 0;

const SHA = '0123456789abcdef0123456789abcdef01234567';

let serial = 0;

/** 新しい配布物のディレクトリを作り、files（名前 → 中身。null はディレクトリ）を置く。既定は 4 つのファイル。 */
function distDir(files: Readonly<Record<string, string | Uint8Array | null>> = defaultFiles()): string {
  const dir = `${work}/dist${serial++}`;
  mkdirSync(dir);
  for (const [name, content] of Object.entries(files)) {
    if (content === null) {
      mkdirSync(`${dir}/${name}`);
    } else {
      writeFileSync(`${dir}/${name}`, content);
    }
  }
  return dir;
}

function defaultFiles(): Record<string, string | Uint8Array> {
  return { LICENSE: 'MIT\n', 'lrexos.ihx': ':00000001FF\n', 'lrexos.noi': '', 'rootfs.json': '{}\n' };
}

function sha256(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

function tool(args: readonly string[]) {
  return spawnSync(process.execPath, ['tools/manifest.ts', ...args], { cwd: root, encoding: 'utf8' });
}

describe('書く形（AD-35）', () => {
  it('キーの順・名前の順・2 文字の字下げ・終わりの改行。大きさ 0 のファイルも書く', () => {
    const files = defaultFiles();
    const dir = distDir(files);
    const run = tool([dir, '0.5.0', SHA, '4.6.0']);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toBe(`${dir}/${MANIFEST_NAME}: lrexos 0.5.0 ${SHA}, 4 files\n`);
    const entry = (name: string) => {
      const content = files[name] ?? '';
      return [
        '    {',
        `      "path": "${name}",`,
        `      "size": ${Buffer.byteLength(content)},`,
        `      "sha256": "${sha256(content)}"`,
        '    }',
      ].join('\n');
    };
    expect(readFileSync(`${dir}/${MANIFEST_NAME}`, 'utf8')).toBe(
      [
        '{',
        '  "name": "lrexos",',
        '  "version": "0.5.0",',
        `  "commit": "${SHA}",`,
        '  "sdcc": "4.6.0",',
        '  "files": [',
        `${entry('LICENSE')},`,
        `${entry('lrexos.ihx')},`,
        `${entry('lrexos.noi')},`,
        entry('rootfs.json'),
        '  ]',
        '}',
        '',
      ].join('\n'),
    );
    // 大きさ 0 のファイル（lrexos.noi）の SHA-256 は、空のバイト列のもの
    expect(sha256('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('シンボリックリンクを通ったパスで動かしても書く（macOS の $TMPDIR は /private/var へのリンク）', () => {
    const tools = `${work}/linked-tools${serial++}`;
    symlinkSync(`${root}tools`, tools);
    const dir = distDir();
    const run = spawnSync(process.execPath, [`${tools}/manifest.ts`, dir, '0.5.0', SHA, '4.6.0'], { encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    expect(existsSync(`${dir}/${MANIFEST_NAME}`)).toBe(true);
  });

  it('名前は、バイトの順（大文字の LICENSE が先）。大きさと SHA-256 は、ファイルのバイト列から', () => {
    const big = new Uint8Array(70_000).map((_, index) => index & 0xff);
    const dir = distDir({ ...defaultFiles(), 'rootfs.json': big });
    const result = buildManifest(dir, '0.5.0', SHA, '4.6.0');
    const manifest = JSON.parse(result.text ?? '{}') as { files: { path: string; size: number; sha256: string }[] };
    expect(manifest.files.map((file) => file.path)).toEqual([...DIST_FILES]);
    expect(manifest.files[3]).toEqual({ path: 'rootfs.json', size: 70_000, sha256: sha256(big) });
  });

  it('版の境界: 0.0.0・10.20.30・大きな数は受ける。コミットは 40 文字ちょうど', () => {
    const errors: string[] = [];
    checkArguments('0.0.0', '0'.repeat(40), '4.6.0', errors);
    checkArguments('10.20.30', 'f'.repeat(40), '4.6.0', errors);
    checkArguments('123456789.0.1', 'a'.repeat(40), '4.6.0', errors);
    expect(errors).toEqual([]);
  });

  it('SDCC の版の定数は、Makefile の SDCC_REQUIRED と同じ（要件 BLD-01。Codex D1-M01）', () => {
    const makefile = readFileSync(`${root}Makefile`, 'utf8');
    const lines = makefile.split('\n').filter((line) => /^(override\s+)?SDCC_REQUIRED\s*:?=/.test(line));
    expect(lines).toEqual([`override SDCC_REQUIRED := ${SDCC_REQUIRED}`]);
    expect(SDCC_REQUIRED).toBe('4.6.0');
  });
});

describe('検査の誤り（終了コード 1。manifest.json を書かない）', () => {
  it.each<[string, string]>([
    ['2 つの数', '0.5'],
    ['4 つの数', '0.5.0.1'],
    ['先頭の 0', '00.5.0'],
    ['途中の数の先頭の 0', '0.05.0'],
    ['v を付けた', 'v0.5.0'],
    ['後ろの空白', '0.5.0 '],
    ['後ろの改行', '0.5.0\n'],
    ['-dev を付けた', '0.5.0-dev'],
    ['空', ''],
  ])('版の形: %s', (_, version) => {
    const dir = distDir();
    const run = tool([dir, version, SHA, '4.6.0']);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(`manifest: the version must be N.N.N (decimal, no leading zeros): "${version}"\n`);
    expect(existsSync(`${dir}/${MANIFEST_NAME}`)).toBe(false);
  });

  it.each<[string, string]>([
    ['39 文字', SHA.slice(1)],
    ['41 文字', `${SHA}0`],
    ['大文字', SHA.toUpperCase()],
    ['16 進でない字', `${SHA.slice(0, 39)}g`],
    ['短い SHA', SHA.slice(0, 7)],
    ['空', ''],
  ])('コミットの形: %s', (_, commit) => {
    const dir = distDir();
    const run = tool([dir, '0.5.0', commit, '4.6.0']);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(`manifest: the commit must be 40 lowercase hexadecimal digits: "${commit}"\n`);
    expect(existsSync(`${dir}/${MANIFEST_NAME}`)).toBe(false);
  });

  it.each<[string, string]>([
    ['形は正しいが古い版', '4.5.0'],
    ['形は正しいが新しい版', '4.6.1'],
    ['次の大きな版', '5.0.0'],
    ['2 つの数', '4.6'],
    ['先頭の 0', '04.6.0'],
    ['後ろの空白', '4.6.0 '],
    ['空', ''],
  ])('SDCC の版は 4.6.0 だけ（Z80-Lens の取り込みの道具と同じ）: %s', (_, sdcc) => {
    const dir = distDir();
    const run = tool([dir, '0.5.0', SHA, sdcc]);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(`manifest: the SDCC version must be 4.6.0: "${sdcc}"\n`);
    expect(existsSync(`${dir}/${MANIFEST_NAME}`)).toBe(false);
  });

  it.each<[string, (files: Record<string, string | Uint8Array | null>) => void, string[]]>([
    ['欠けたファイル', (files) => delete files['lrexos.noi'], ['lrexos.noi: missing']],
    ['4 つとも無い', (files) => DIST_FILES.forEach((name) => delete files[name]), DIST_FILES.map((name) => `${name}: missing`)],
    ['余りのファイル', (files) => (files['lrexos.map'] = 'x'), ['lrexos.map: not one of the distribution files']],
    ['前からある manifest.json', (files) => (files[MANIFEST_NAME] = 'old'), [`${MANIFEST_NAME}: not one of the distribution files`]],
    ['余りのディレクトリ', (files) => (files.bin = null), ['bin: not one of the distribution files']],
    ['名前の大文字と小文字の違い', (files) => {
      delete files.LICENSE;
      files['License.txt'] = 'x';
    }, ['LICENSE: missing', 'License.txt: not one of the distribution files']],
    ['ファイルの名前のディレクトリ', (files) => (files['lrexos.ihx'] = null), ['lrexos.ihx: not a regular file']],
  ])('%s', (_, change, messages) => {
    const files: Record<string, string | Uint8Array | null> = defaultFiles();
    change(files);
    const dir = distDir(files);
    const before = existsSync(`${dir}/${MANIFEST_NAME}`) ? readFileSync(`${dir}/${MANIFEST_NAME}`, 'utf8') : undefined;
    const run = tool([dir, '0.5.0', SHA, '4.6.0']);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(messages.map((message) => `manifest: ${message}\n`).join(''));
    // 前からあった manifest.json は、書き換えない
    const after = existsSync(`${dir}/${MANIFEST_NAME}`) ? readFileSync(`${dir}/${MANIFEST_NAME}`, 'utf8') : undefined;
    expect(after).toBe(before);
  });

  it('シンボリックリンクはたどらず、誤り（指す先が正しいファイルでも）', () => {
    const files = defaultFiles();
    const dir = distDir({ ...files, 'lrexos.ihx': null });
    rmSync(`${dir}/lrexos.ihx`, { recursive: true });
    writeFileSync(`${dir}/../real${serial}.ihx`, files['lrexos.ihx'] ?? '');
    symlinkSync(`../real${serial}.ihx`, `${dir}/lrexos.ihx`);
    const run = tool([dir, '0.5.0', SHA, '4.6.0']);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe('manifest: lrexos.ihx: not a regular file\n');
    expect(existsSync(`${dir}/${MANIFEST_NAME}`)).toBe(false);
  });

  it('複数の誤りは、すべてを並べて出す（引数の形が先、ディレクトリの中身は名前の順）', () => {
    const files: Record<string, string | Uint8Array | null> = defaultFiles();
    delete files.LICENSE;
    files.zzz = 'x';
    files.aaa = 'x';
    files['rootfs.json'] = null;
    const dir = distDir(files);
    const run = tool([dir, '0.5', 'X', '4.6.0.0']);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(
      [
        'manifest: the version must be N.N.N (decimal, no leading zeros): "0.5"',
        'manifest: the commit must be 40 lowercase hexadecimal digits: "X"',
        'manifest: the SDCC version must be 4.6.0: "4.6.0.0"',
        'manifest: LICENSE: missing',
        'manifest: aaa: not one of the distribution files',
        'manifest: rootfs.json: not a regular file',
        'manifest: zzz: not one of the distribution files',
        '',
      ].join('\n'),
    );
    expect(existsSync(`${dir}/${MANIFEST_NAME}`)).toBe(false);
  });
});

describe('使い方とファイルの誤り（終了コード 2。manifest.json を書かない）', () => {
  it.each<[string, string[]]>([
    ['引数が無い', []],
    ['引数が 3 つ', ['x', '0.5.0', SHA]],
    ['引数が 5 つ', ['x', '0.5.0', SHA, '4.6.0', 'extra']],
  ])('%s', (_, args) => {
    const run = tool(args);
    expect(run.status).toBe(2);
    expect(run.stderr).toBe('usage: node tools/manifest.ts <dist-dir> <version> <commit> <sdcc-version>\n');
  });

  it('ディレクトリが無い・ファイル', () => {
    const missing = tool([`${work}/nosuch`, '0.5.0', SHA, '4.6.0']);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toBe(`manifest: cannot read the directory: ${work}/nosuch\n`);
    writeFileSync(`${work}/plain`, '');
    const file = tool([`${work}/plain`, '0.5.0', SHA, '4.6.0']);
    expect(file.status).toBe(2);
    expect(file.stderr).toBe(`manifest: cannot read the directory: ${work}/plain\n`);
  });

  it.skipIf(isRoot)('読めないファイル', () => {
    const dir = distDir();
    chmodSync(`${dir}/rootfs.json`, 0o000);
    try {
      const run = tool([dir, '0.5.0', SHA, '4.6.0']);
      expect(run.status).toBe(2);
      expect(run.stderr).toBe(`manifest: cannot read: ${dir}/rootfs.json\n`);
      expect(existsSync(`${dir}/${MANIFEST_NAME}`)).toBe(false);
    } finally {
      chmodSync(`${dir}/rootfs.json`, 0o644);
    }
  });

  it.skipIf(isRoot)('書けないディレクトリ', () => {
    const dir = distDir();
    chmodSync(dir, 0o555);
    try {
      const run = tool([dir, '0.5.0', SHA, '4.6.0']);
      expect(run.status).toBe(2);
      expect(run.stderr).toBe(`manifest: cannot write: ${dir}/${MANIFEST_NAME}\n`);
      expect(existsSync(`${dir}/${MANIFEST_NAME}`)).toBe(false);
    } finally {
      chmodSync(dir, 0o755);
    }
  });

  it('検査の誤りと、ファイルを読めない誤りが重なれば、検査の誤り（読む前に止める）', () => {
    const dir = distDir({ ...defaultFiles(), extra: 'x' });
    if (!isRoot) {
      chmodSync(`${dir}/rootfs.json`, 0o000);
    }
    try {
      const run = tool([dir, '0.5.0', SHA, '4.6.0']);
      expect(run.status).toBe(1);
      expect(run.stderr).toBe('manifest: extra: not one of the distribution files\n');
    } finally {
      chmodSync(`${dir}/rootfs.json`, 0o644);
    }
  });
});
