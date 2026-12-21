// FS イメージの検査の一致のテスト（docs/architecture.md の 5.2・6.1。Codex の設計レビュー 4B1-M12。
// 要件 FS-02、FS-05、DEV-01。docs/hostfs-protocol.md の 7 章・9.3）。
//
// 同じエントリーの並びを、tools/fs-image.ts の検査（check。/dev の中身だけは、rootfs/dev を置いた buildFsImage）と、
// Z80-Lens の Import（createHostFs の importImage。予約のディレクトリは /dev）に通し、両方が受けるか、両方が断るかを
// 比べる。Z80-Lens に渡す JSON は、tools/fs-image.ts の書き出し（serialize）で作る。断るときは、誤りの種類が
// 対応すること。複数の誤りがあるときは、Z80-Lens が返す 1 つ（9.3 の番号の順の最初）が、道具が並べた誤りの
// どれかに対応すること。
//
// 比べるのは、両方に入口がある検査（名前・パス・重なり・上限・/dev の中身）だけ。対象の外: UTF-8 として正しくない
// 名前（JSON にできない）、名前の中の「/」（Z80-Lens ではパスの区切り）、骨組みのディレクトリと同じパスのファイル
// （要件 FS-08 の道具だけの決まり）、親の無いエントリー（道具はディレクトリをたどって作るので、起きない）。JSON に
// 固有の誤り（壊れた JSON・Base64・版の違い）は、Z80-Lens の側だけで確かめる。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  HOST_FS_MAX_DEPTH,
  HOST_FS_MAX_ENTRIES,
  HOST_FS_MAX_FILE_BYTES,
  HOST_FS_MAX_NAME_BYTES,
  HOST_FS_MAX_PATH_BYTES,
  HOST_FS_MAX_TOTAL_BYTES,
  LREXOS_RESERVED_DIRECTORIES,
  createHostFs,
} from '@z80-lens/hostfs';
import type { FsImageErrorKind } from '@z80-lens/hostfs';
import { afterAll, describe, expect, it } from 'vitest';
import { LIMITS, SKELETON, buildFsImage, check, serialize } from '../../tools/fs-image.ts';
import type { FsEntry } from '../../tools/fs-image.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
mkdirSync(`${root}build`, { recursive: true });
const work = mkdtempSync(`${root}build/test-fs-agreement-`);
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** 道具の誤りの文 → Z80-Lens の誤りの種類。 */
const KIND_OF: readonly [RegExp, FsImageErrorKind][] = [
  [/: the name must be 1 to 63 bytes \(0\)$/, 'invalid-path'],
  [/: the name must be 1 to 63 bytes \((6[4-9]|[7-9][0-9]|[1-9][0-9]{2,})\)$/, 'name-too-long'],
  [/: the path is longer than 127 bytes \(\d+\)$/, 'name-too-long'],
  [/: the name has a control character or "\/"$/, 'invalid-path'],
  [/: the name must not be "\." or "\.\."$/, 'invalid-path'],
  [/: the path is used twice$/, 'duplicate-path'],
  [/: the directory is deeper than 16 levels \(\d+\)$/, 'too-deep'],
  [/: the file is larger than 1048576 bytes \(\d+\)$/, 'file-too-large'],
  [/^the initial FS has more than 1024 entries \(\d+\)$/, 'too-many-entries'],
  [/^the files are larger than 4194304 bytes in total \(\d+\)$/, 'no-space'],
  [/: \/dev must not come from the rootfs directory/, 'reserved-not-empty'],
];

function kindOf(message: string): FsImageErrorKind {
  const found = KIND_OF.find(([pattern]) => pattern.test(message));
  if (found === undefined) {
    throw new Error(`no Z80-Lens error kind for: ${message}`);
  }
  return found[1];
}

/** Z80-Lens の Import の結果（受けたら undefined、断ったら誤りの種類）。 */
function z80Lens(entries: readonly FsEntry[]): FsImageErrorKind | undefined {
  const fs = createHostFs({ reservedDirectories: LREXOS_RESERVED_DIRECTORIES });
  const result = fs.importImage(Buffer.from(serialize(entries), 'utf8'));
  return result.ok ? undefined : result.error.kind;
}

/** 道具の検査の結果（誤りの文の並び）。 */
function tool(entries: readonly FsEntry[]): string[] {
  const errors: string[] = [];
  check(entries, errors);
  return errors;
}

/** 両方が同じに判断すること。断るときは、Z80-Lens の種類が、道具の誤りのどれかに対応すること。 */
function expectAgreement(entries: readonly FsEntry[], expected: FsImageErrorKind | undefined): void {
  const errors = tool(entries);
  const kind = z80Lens(entries);
  expect(kind).toBe(expected);
  if (expected === undefined) {
    expect(errors).toEqual([]);
  } else {
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.map(kindOf)).toContain(expected);
  }
}

/** 骨組み（要件 FS-08）と、渡したエントリー。path は文字列（UTF-8 にする）、content が undefined ならディレクトリ。 */
function image(...extra: readonly { path: string; content?: Buffer }[]): FsEntry[] {
  return [
    ...SKELETON.map((path) => ({ path: Buffer.from(path), origin: 'skeleton' })),
    ...extra.map(({ path, content }) => ({ path: Buffer.from(path), content, origin: 'case' })),
  ];
}

const file = (path: string, size = 0) => ({ path, content: Buffer.alloc(size) });
const dir = (path: string) => ({ path });
/** /home の下に、深さ depth（/home が 1 段目）までのディレクトリの並びを作る。 */
function chain(depth: number, name = 'd'): { path: string }[] {
  const dirs: { path: string }[] = [];
  let path = '/home';
  for (let level = 2; level <= depth; level++) {
    path += `/${name}`;
    dirs.push(dir(path));
  }
  return dirs;
}

describe('両方が受ける（境界の値。要件 FS-02、FS-05）', () => {
  it.each<[string, FsEntry[]]>([
    ['骨組みだけ', image()],
    ['63 バイトの名前', image(file(`/home/${'n'.repeat(HOST_FS_MAX_NAME_BYTES)}`))],
    ['62 バイトの名前（2 バイトの字 31 個）', image(file(`/home/${'\u00e9'.repeat(31)}`))],
    ['127 バイトのパス', image(dir(`/home/${'p'.repeat(63)}`), file(`/home/${'p'.repeat(63)}/${'q'.repeat(57)}`))],
    ['空白・~・... の名前', image(file('/home/a b'), file('/home/~'), file('/home/...'))],
    ['深さ 16 のディレクトリと、その中のファイル（17 個の名前）', image(...chain(HOST_FS_MAX_DEPTH), file(`/home${'/d'.repeat(HOST_FS_MAX_DEPTH - 1)}/f`))],
    ['1 MiB のファイル', image(file('/home/big', HOST_FS_MAX_FILE_BYTES))],
    ['合計 4 MiB', image(...[0, 1, 2, 3].map((index) => file(`/tmp/m${index}`, HOST_FS_MAX_FILE_BYTES)))],
    ['エントリー 1,024', image(...Array.from({ length: HOST_FS_MAX_ENTRIES - SKELETON.length }, (_, index) => file(`/home/f${index}`)))],
  ])('%s', (_, entries) => {
    expectAgreement(entries, undefined);
  });

  it('上限の値は、道具と Z80-Lens で同じ', () => {
    expect(LIMITS).toEqual({
      nameBytes: HOST_FS_MAX_NAME_BYTES,
      pathBytes: HOST_FS_MAX_PATH_BYTES,
      depth: HOST_FS_MAX_DEPTH,
      fileBytes: HOST_FS_MAX_FILE_BYTES,
      totalBytes: HOST_FS_MAX_TOTAL_BYTES,
      entries: HOST_FS_MAX_ENTRIES,
    });
  });
});

describe('両方が断る（1 つ超え・形の誤り。要件 FS-02、FS-05）', () => {
  it.each<[string, FsEntry[], FsImageErrorKind]>([
    ['64 バイトの名前', image(file(`/home/${'n'.repeat(64)}`)), 'name-too-long'],
    ['64 バイトの名前（2 バイトの字 31 個と 2 文字）', image(file(`/home/${'\u00e9'.repeat(31)}ab`)), 'name-too-long'],
    ['128 バイトのパス', image(dir(`/home/${'p'.repeat(63)}`), file(`/home/${'p'.repeat(63)}/${'q'.repeat(58)}`)), 'name-too-long'],
    ['NUL の名前', image(file('/home/a\u0000b')), 'invalid-path'],
    ['0x01 の名前', image(file('/home/a\u0001b')), 'invalid-path'],
    ['0x1F の名前（制御文字の最後）', image(file('/home/a\u001fb')), 'invalid-path'],
    ['改行の名前', image(file('/home/a\nb')), 'invalid-path'],
    ['DEL の名前', image(file('/home/a\u007fb')), 'invalid-path'],
    ['. の名前', image(file('/home/.')), 'invalid-path'],
    ['.. の名前', image(dir('/home/..')), 'invalid-path'],
    ['空の名前（//）', image(file('/home//x')), 'invalid-path'],
    ['空の名前（/ で終わる）', image(dir('/home/')), 'invalid-path'],
    ['同じパスのファイル 2 つ', image(file('/home/x'), file('/home/x')), 'duplicate-path'],
    ['同じパスのファイルとディレクトリ', image(file('/home/x'), dir('/home/x')), 'duplicate-path'],
    ['骨組みと同じパスのディレクトリ', image(dir('/home')), 'duplicate-path'],
    ['深さ 17 のディレクトリ', image(...chain(HOST_FS_MAX_DEPTH + 1)), 'too-deep'],
    ['1 MiB を 1 バイト超えるファイル', image(file('/home/big', HOST_FS_MAX_FILE_BYTES + 1)), 'file-too-large'],
    ['合計が 4 MiB を 1 バイト超える', image(...[0, 1, 2, 3].map((index) => file(`/tmp/m${index}`, HOST_FS_MAX_FILE_BYTES)), file('/home/one', 1)), 'no-space'],
    ['エントリー 1,025', image(...Array.from({ length: HOST_FS_MAX_ENTRIES - SKELETON.length + 1 }, (_, index) => file(`/home/f${index}`))), 'too-many-entries'],
  ])('%s', (_, entries, kind) => {
    expectAgreement(entries, kind);
  });
});

describe('複数の誤り（道具は並べ、Z80-Lens は 9.3 の順の最初の 1 つ）', () => {
  it.each<[string, FsEntry[], FsImageErrorKind]>([
    ['長い名前と大きなファイル（Z80-Lens は 6 のパスが先）', image(file(`/home/${'n'.repeat(64)}`, HOST_FS_MAX_FILE_BYTES + 1)), 'name-too-long'],
    ['大きなファイルと同じパス（7 の内容が先）', image(file('/home/x', HOST_FS_MAX_FILE_BYTES + 1), file('/home/x')), 'file-too-large'],
    ['同じパスと深さ（8 の重なりが先）', image(...chain(HOST_FS_MAX_DEPTH + 1), file('/home/x'), file('/home/x')), 'duplicate-path'],
    ['エントリーの数と制御文字（4 の数が先）', image(...Array.from({ length: HOST_FS_MAX_ENTRIES - SKELETON.length }, (_, index) => file(`/home/f${index}`)), file('/home/a\u0001')), 'too-many-entries'],
  ])('%s', (_, entries, kind) => {
    const errors = tool(entries);
    expect(errors.length).toBeGreaterThan(1);
    expectAgreement(entries, kind);
  });
});

describe('/dev の中身（要件 DEV-01。hostfs-protocol.md 9.3 の 11）', () => {
  it('道具は rootfs/dev を断り、Z80-Lens は /dev の中のエントリーを断る', () => {
    const rootfs = `${work}/rootfs`;
    mkdirSync(`${rootfs}/dev`, { recursive: true });
    writeFileSync(`${rootfs}/dev/x`, '');
    const result = buildFsImage(rootfs, []);
    expect(result.text).toBeUndefined();
    expect(result.errors.map(kindOf)).toEqual(['reserved-not-empty']);
    // 同じエントリーを Z80-Lens に渡す（道具の並びの代わりに、/dev/x を足したもの）
    expect(z80Lens(image(file('/dev/x')))).toBe('reserved-not-empty');
    expect(z80Lens(image(dir('/dev/sub')))).toBe('reserved-not-empty');
  });

  it('空の /dev は、両方が受ける（道具は骨組みとして作る）', () => {
    const rootfs = `${work}/rootfs-empty`;
    mkdirSync(rootfs);
    const result = buildFsImage(rootfs, []);
    expect(result.errors).toEqual([]);
    expect(z80Lens(result.entries)).toBeUndefined();
  });
});
