// tools/fs-image.ts のテスト（docs/architecture.md の AD-30。docs/hostfs-protocol.md の 7 章・9 章、HP-10。
// 要件 FS-02、FS-05、FS-07、FS-08、CMD-04）。
// 作った置き場所（build/test-fs-image-*）に rootfs のディレクトリと .lrx を置き、骨組み・並び・正規の形・
// 各検査の誤りと境界・終了コードを確かめる。Z80-Lens の HostFS が、作ったイメージを読み込んで書き出すと、
// 同じバイト列になることも確かめる（Import の検査と書き出しの形が、道具と同じ）。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HOST_FS_MAX_FILE_BYTES, LREXOS_RESERVED_DIRECTORIES, createHostFs } from '@z80-lens/hostfs';
import { afterAll, describe, expect, it } from 'vitest';
import { LIMITS, SKELETON, buildFsImage, check, checkName } from '../../tools/fs-image.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
mkdirSync(`${root}build`, { recursive: true });
const work = mkdtempSync(`${root}build/test-fs-image-`);
afterAll(() => rmSync(work, { recursive: true, force: true }));

let serial = 0;

/** 新しい rootfs のディレクトリを作り、files（相対パス → 中身。null はディレクトリ）を置く。 */
function rootfs(files: Readonly<Record<string, string | Uint8Array | null>> = {}): string {
  const dir = `${work}/rootfs${serial++}`;
  mkdirSync(dir);
  for (const [path, content] of Object.entries(files)) {
    if (content === null) {
      mkdirSync(`${dir}/${path}`, { recursive: true });
    } else {
      mkdirSync(`${dir}/${path}`.replace(/\/[^/]*$/, ''), { recursive: true });
      writeFileSync(`${dir}/${path}`, content);
    }
  }
  return dir;
}

/** .lrx のファイルを作る（中身は名前の文字。道具は中身を検査しない）。 */
function app(name: string, sub = `apps${serial++}`): string {
  mkdirSync(`${work}/${sub}`, { recursive: true });
  const path = `${work}/${sub}/${name}.lrx`;
  writeFileSync(path, name);
  return path;
}

function tool(args: readonly string[]) {
  return spawnSync(process.execPath, ['tools/fs-image.ts', ...args], { cwd: root, encoding: 'utf8' });
}

/**
 * Z80-Lens の HostFS に読み込んで書き出したバイト列が、読み込んだバイト列と同じこと（HP-10）。
 * 文字列に戻さずに比べる（TextDecoder は、先頭の BOM を黙って取り除く。Codex のレビュー L4-m01）。
 * 比べるときは、1 バイトを 1 文字にする（latin1）。違ったときの差が読める。
 */
function expectSameThroughZ80Lens(image: string | Uint8Array): void {
  const bytes = typeof image === 'string' ? Buffer.from(image, 'utf8') : Buffer.from(image);
  const fs = createHostFs({ reservedDirectories: LREXOS_RESERVED_DIRECTORIES });
  const result = fs.importImage(bytes);
  if (!result.ok) {
    throw new Error(`Z80-Lens rejected the image: ${JSON.stringify(result.error)}`);
  }
  expect(Buffer.from(fs.exportImage()).toString('latin1')).toBe(bytes.toString('latin1'));
}

function paths(text: string | undefined): string[] {
  const image = JSON.parse(text ?? '{}') as { entries: { path: string }[] };
  return image.entries.map((entry) => entry.path);
}

describe('作るイメージ（AD-30、HP-10、要件 FS-08）', () => {
  it('骨組みの 5 つのディレクトリ、rootfs の中身、/bin のアプリを、パスのバイト順の正規の形で書く', () => {
    const dir = rootfs({ 'home/readme.txt': 'hi\n', 'home/sub/a': '', etc: null, 'etc/conf': 'x' });
    const result = buildFsImage(dir, [app('ls'), app('cat')]);
    expect(result.errors).toEqual([]);
    expect(result.text).toBe(
      [
        '{',
        '  "format": "lrexos-fs",',
        '  "version": 1,',
        '  "entries": [',
        '    {"path": "/bin", "type": "dir"},',
        '    {"path": "/bin/cat", "type": "file", "content": "Y2F0"},',
        '    {"path": "/bin/ls", "type": "file", "content": "bHM="},',
        '    {"path": "/dev", "type": "dir"},',
        '    {"path": "/etc", "type": "dir"},',
        '    {"path": "/etc/conf", "type": "file", "content": "eA=="},',
        '    {"path": "/home", "type": "dir"},',
        '    {"path": "/home/readme.txt", "type": "file", "content": "aGkK"},',
        '    {"path": "/home/sub", "type": "dir"},',
        '    {"path": "/home/sub/a", "type": "file", "content": ""},',
        '    {"path": "/tmp", "type": "dir"}',
        '  ]',
        '}',
        '',
      ].join('\n'),
    );
    expectSameThroughZ80Lens(result.text ?? '');
  });

  it('空の rootfs でも、骨組みは要件 FS-08 の 5 つ（/dev は空。要件 DEV-01）', () => {
    const result = buildFsImage(rootfs(), []);
    expect(paths(result.text)).toEqual([...SKELETON]);
    expectSameThroughZ80Lens(result.text ?? '');
  });

  it('並びは、名前の UTF-8 のバイト順（大文字が先、ASCII の外が後。要件 FS-07）。" と \\ はエスケープする', () => {
    // macOS のファイルシステムは、大文字と小文字を区別しないことがあるので、同じ字の大文字と小文字は並べない
    const dir = rootfs({ 'home/b': '', 'home/C': '', 'home/\u00e9': '', 'home/a"b': '', 'home/a\\b': '', 'home/z': '' });
    const result = buildFsImage(dir, []);
    expect(paths(result.text).filter((path) => path.startsWith('/home/'))).toEqual([
      '/home/C',
      '/home/a"b',
      '/home/a\\b',
      '/home/b',
      '/home/z',
      '/home/\u00e9',
    ]);
    expect(result.text).toContain('{"path": "/home/a\\"b", "type": "file", "content": ""}');
    expect(result.text).toContain('{"path": "/home/a\\\\b", "type": "file", "content": ""}');
    expectSameThroughZ80Lens(result.text ?? '');
  });

  it('上限ちょうどは作れる: 名前 63 バイト、パス 127 バイト、ディレクトリの深さ 16（その中のファイルも）、1 ファイル 1 MiB', () => {
    const deep = `home/${Array.from({ length: 15 }, () => 'd').join('/')}`; // /home を 1 段目として 16 段
    const dir = rootfs({
      [`home/${'n'.repeat(63)}`]: '',
      [`home/${'p'.repeat(63)}/${'q'.repeat(57)}`]: '', // 6 + 63 + 1 + 57 = 127 バイト
      [`${deep}/file`]: 'f',
      'home/big': new Uint8Array(HOST_FS_MAX_FILE_BYTES),
    });
    const result = buildFsImage(dir, []);
    expect(result.errors).toEqual([]);
    expectSameThroughZ80Lens(result.text ?? '');
  });

  it('エントリー 1,024 とファイルの合計 4 MiB は作れる', () => {
    const files: Record<string, Uint8Array> = {};
    for (let index = 0; index < LIMITS.entries - SKELETON.length - 4; index++) {
      files[`home/f${index}`] = new Uint8Array(0);
    }
    for (let index = 0; index < 4; index++) {
      files[`tmp/m${index}`] = new Uint8Array(HOST_FS_MAX_FILE_BYTES);
    }
    const result = buildFsImage(rootfs(files), []);
    expect(result.errors).toEqual([]);
    expect(result.entries).toHaveLength(LIMITS.entries);
    expectSameThroughZ80Lens(result.text ?? '');
  });

  it('同じ入力からは、同じバイト列', () => {
    const dir = rootfs({ 'home/x': 'x', 'home/y': 'y' });
    const lrx = [app('hello')];
    expect(buildFsImage(dir, lrx).text).toBe(buildFsImage(dir, lrx).text);
  });

  it('今のリポジトリの rootfs/ と make apps のアプリから作った build/rootfs.json（make rootfs）', () => {
    const bytes = readFileSync(`${root}build/rootfs.json`);
    const text = bytes.toString('utf8');
    // 外部コマンド 11 本と、サンプルアプリ 4 本（AD-36）
    const names = ['cat', 'cp', 'grep', 'guess', 'head', 'hello', 'hexdump', 'led', 'ls', 'memo', 'mkdir', 'primes', 'rm', 'uname', 'wc'];
    const apps = names.map((name) => `${root}build/bin/${name}.lrx`);
    expect(buildFsImage(`${root}rootfs`, apps).text).toBe(text);
    expect(paths(text)).toEqual(['/bin', ...names.map((name) => `/bin/${name}`), '/dev', '/etc', '/home', '/home/readme.txt', '/tmp']);
    expectSameThroughZ80Lens(bytes);
  });
});

describe('検査の誤り（AD-30。要件 FS-02、FS-05、DEV-01）', () => {
  it.each<[string, Record<string, string | Uint8Array | null>, string]>([
    ['rootfs/bin', { 'bin/x': '' }, '/bin must not come from the rootfs directory'],
    ['空の rootfs/bin', { bin: null }, '/bin must not come from the rootfs directory'],
    ['rootfs/dev', { dev: null }, '/dev must not come from the rootfs directory'],
    ['骨組みと同じ名前のファイル', { etc: 'x' }, '/etc must be a directory'],
    ['64 バイトの名前', { [`home/${'n'.repeat(64)}`]: '' }, 'the name must be 1 to 63 bytes (64)'],
    ['128 バイトのパス', { [`home/${'p'.repeat(63)}/${'q'.repeat(58)}`]: '' }, 'the path is longer than 127 bytes (128)'],
    ['制御文字の名前', { 'home/a\tb': '' }, 'the name has a control character'],
    ['DEL の名前', { 'home/a\u007fb': '' }, 'the name has a control character'],
    ['深さ 17 のディレクトリ', { [`home/${Array.from({ length: 16 }, () => 'd').join('/')}`]: null }, 'the directory is deeper than 16 levels (17)'],
    ['1 MiB を超えるファイル', { 'home/big': new Uint8Array(HOST_FS_MAX_FILE_BYTES + 1) }, 'the file is larger than 1048576 bytes (1048577)'],
  ])('%s', (_, files, message) => {
    const result = buildFsImage(rootfs(files), []);
    expect(result.text).toBeUndefined();
    expect(result.errors.join('\n')).toContain(message);
  });

  it('名前の規則（ホストのファイルシステムが作れない名前は、関数で直接確かめる）', () => {
    expect(checkName(Buffer.from([0x61, 0xff]))).toBe('the name is not valid UTF-8');
    expect(checkName(Buffer.from([0xc3]))).toBe('the name is not valid UTF-8'); // 途中で切れた並び
    expect(checkName(Buffer.alloc(0))).toBe('the name must be 1 to 63 bytes (0)');
    expect(checkName(Buffer.from('.'))).toBe('the name must not be "." or ".."');
    expect(checkName(Buffer.from('..'))).toBe('the name must not be "." or ".."');
    expect(checkName(Buffer.from('a/b'))).toBe('the name has a control character or "/"');
    expect(checkName(Buffer.from([0x61, 0x01]))).toBe('the name has a control character or "/"');
    expect(checkName(Buffer.from([0x61, 0x1f]))).toBe('the name has a control character or "/"'); // 制御文字の最後
    expect(checkName(Buffer.from('a b'))).toBeUndefined(); // 空白（0x20）は名前に使える
    expect(checkName(Buffer.from('\u00e9'.repeat(31)))).toBeUndefined(); // 62 バイト
    expect(checkName(Buffer.from(`${'\u00e9'.repeat(31)}ab`))).toBe('the name must be 1 to 63 bytes (64)');
    expect(checkName(Buffer.from('...'))).toBeUndefined();
  });

  it('1 つのパスには、名前の誤りを最初の 1 つだけ出す。種類と置き場所の誤りがあれば、名前・パス・上限は調べない', () => {
    const errors: string[] = [];
    check([{ path: Buffer.from('/a\u0001/b\u0002'), content: Buffer.alloc(0), origin: 'x' }], errors);
    expect(errors).toEqual(['x: /a\u0001/b\u0002: the name has a control character or "/"']);
    const dir = rootfs({ [`home/${'n'.repeat(64)}`]: '' });
    symlinkSync('x', `${dir}/home/link`);
    expect(buildFsImage(dir, []).errors).toEqual([`${dir}/home/link: not a regular file or a directory`]);
  });

  it('シンボリックリンクはたどらず、誤り', () => {
    const dir = rootfs({ 'home/real': 'x' });
    symlinkSync('real', `${dir}/home/link`);
    symlinkSync('/tmp', `${dir}/home/dirlink`);
    const result = buildFsImage(dir, []);
    expect(result.errors).toEqual([
      `${dir}/home/dirlink: not a regular file or a directory`,
      `${dir}/home/link: not a regular file or a directory`,
    ]);
  });

  it('同じ名前のアプリが 2 つ', () => {
    const result = buildFsImage(rootfs(), [app('ls'), app('ls')]);
    expect(result.errors.join('\n')).toContain('/bin/ls: the path is used twice');
  });

  it('アプリの名前も、名前の規則で調べる', () => {
    const result = buildFsImage(rootfs(), [app('x'.repeat(64))]);
    expect(result.errors.join('\n')).toContain('the name must be 1 to 63 bytes (64)');
  });

  it('エントリーが 1,025、ファイルの合計が 4 MiB を超える', () => {
    const files: Record<string, Uint8Array> = {};
    for (let index = 0; index < LIMITS.entries - SKELETON.length + 1; index++) {
      files[`home/f${index}`] = new Uint8Array(0);
    }
    expect(buildFsImage(rootfs(files), []).errors).toEqual(['the initial FS has more than 1024 entries (1025)']);
    const big: Record<string, Uint8Array> = {};
    for (let index = 0; index < 4; index++) {
      big[`tmp/m${index}`] = new Uint8Array(HOST_FS_MAX_FILE_BYTES);
    }
    big['home/one'] = new Uint8Array(1);
    expect(buildFsImage(rootfs(big), []).errors).toEqual(['the files are larger than 4194304 bytes in total (4194305)']);
  });
});

describe('使い方と終了コード（AD-30。executable-format.md の EF-13 と同じ形）', () => {
  it('作ったら 0 で、エントリーの数とファイルの大きさを 1 行で出す', () => {
    const out = `${work}/ok.json`;
    const run = tool([out, rootfs({ 'home/readme.txt': 'hi\n' }), app('ls')]);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toBe(`${out}: 7 entries, 2 files, 5 B\n`);
    expect(paths(readFileSync(out, 'utf8'))).toContain('/bin/ls');
  });

  it('検査の誤りは 1 で、前の出力を消す', () => {
    const out = `${work}/bad.json`;
    writeFileSync(out, 'old');
    const run = tool([out, rootfs({ dev: null })]);
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/^fs-image: .*\/dev: \/dev must not come from the rootfs directory/);
    expect(existsSync(out)).toBe(false);
  });

  it.each<[string, (out: string) => string[], RegExp]>([
    ['引数が無い', () => [], /^usage: /],
    ['rootfs が無い', (out) => [out], /^usage: /],
    ['rootfs のディレクトリが無い', (out) => [out, `${work}/nosuch`], /cannot read the directory/],
    ['rootfs がファイル', (out) => [out, app('file')], /not a directory/],
    ['.lrx でないアプリ', (out) => [out, rootfs(), `${work}/x.bin`], /an app must be a \.lrx file/],
    ['無いアプリ', (out) => [out, rootfs(), `${work}/nosuch.lrx`], /cannot read: /],
  ])('%s は 2 で、前の出力を消す', (_, args, message) => {
    const out = `${work}/usage${serial++}.json`;
    writeFileSync(out, 'old');
    const run = tool(args(out));
    expect(run.status).toBe(2);
    expect(run.stderr).toMatch(message);
    if (args(out).length > 0) {
      expect(existsSync(out)).toBe(false);
    }
  });
});
