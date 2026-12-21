// SPDX-License-Identifier: MIT
//
// 配布物のマニフェスト（build/dist/manifest.json）を書く（docs/architecture.md の AD-35。要件 REL-04。
// Z80-Lens の設計書 S4b-3）。make dist が、作ったツリーのこの道具を動かす。
//
//   node tools/manifest.ts <dist-dir> <version> <commit> <sdcc-version>
//
// 確かめること（誤りは、すべてを並べて出す）:
// - ディレクトリの中身が、ちょうど 4 つの通常のファイル（LICENSE・lrexos.ihx・lrexos.noi・rootfs.json）。
//   シンボリックリンクはたどらず、誤り。ディレクトリや manifest.json を含め、ほかのものは余り。
// - 版が「数.数.数」（10 進。先頭に 0 を付けない）。SDCC の版が 4.6.0（要件 BLD-01。Z80-Lens の取り込みの道具と
//   同じ。Makefile の SDCC_REQUIRED と同じ値。Codex D1-M01）。コミットが 40 文字の小文字の 16 進。
//
// キーは name・version・commit・sdcc・files の順。files は、名前のバイト順に、path・size・sha256。JSON は
// 2 文字の字下げ（JSON.stringify の形）で、終わりに改行を 1 つ。終了コード: 0 = 書いた、1 = 検査に失敗、
// 2 = 使い方かファイルの誤り（fs-image.ts と同じ）。1 と 2 のときは manifest.json を書かない（書くのに失敗
// したら、書きかけを消す）。文は英語（AD-21）。外部の部品は使わない（AD-11）。

import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 配布物のファイル（名前のバイト順）。 */
export const DIST_FILES: readonly string[] = ['LICENSE', 'lrexos.ihx', 'lrexos.noi', 'rootfs.json'];
/** マニフェストのファイルの名前。 */
export const MANIFEST_NAME = 'manifest.json';
/** 配布物を作る SDCC の版（要件 BLD-01。Makefile の SDCC_REQUIRED と同じ値。テストが比べる）。 */
export const SDCC_REQUIRED = '4.6.0';

/** 「数.数.数」（10 進。先頭に 0 を付けない）。Z80-Lens の取り込みの道具の形より狭い。 */
const VERSION_FORM = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/;
/** コミットの SHA（40 文字の小文字の 16 進）。 */
const COMMIT_FORM = /^[0-9a-f]{40}$/;

export interface ManifestFile {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}

export interface Manifest {
  readonly name: 'lrexos';
  readonly version: string;
  readonly commit: string;
  readonly sdcc: string;
  readonly files: readonly ManifestFile[];
}

export interface ManifestResult {
  /** 書く JSON（誤りがあれば undefined）。 */
  readonly text?: string;
  readonly errors: readonly string[];
}

/** 使い方かファイルの誤り（終了コード 2）。 */
export class UsageError extends Error {}

function byBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

/** 引数の形（版・コミット・SDCC の版）を確かめ、誤りを errors に足す。 */
export function checkArguments(version: string, commit: string, sdcc: string, errors: string[]): void {
  if (!VERSION_FORM.test(version)) {
    errors.push(`the version must be N.N.N (decimal, no leading zeros): "${version}"`);
  }
  if (!COMMIT_FORM.test(commit)) {
    errors.push(`the commit must be 40 lowercase hexadecimal digits: "${commit}"`);
  }
  if (sdcc !== SDCC_REQUIRED) {
    errors.push(`the SDCC version must be ${SDCC_REQUIRED}: "${sdcc}"`);
  }
}

/** ディレクトリの中身が、ちょうど 4 つの通常のファイルであることを確かめ、誤りを errors に足す。 */
export function checkDirectory(dir: string, errors: string[]): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    throw new UsageError(`cannot read the directory: ${dir}`);
  }
  const present = new Set(names);
  for (const name of DIST_FILES) {
    if (!present.has(name)) {
      errors.push(`${name}: missing`);
    }
  }
  for (const name of [...names].sort(byBytes)) {
    if (!DIST_FILES.includes(name)) {
      errors.push(`${name}: not one of the distribution files`);
      continue;
    }
    let isFile: boolean;
    try {
      isFile = lstatSync(join(dir, name)).isFile();
    } catch {
      throw new UsageError(`cannot read: ${join(dir, name)}`);
    }
    if (!isFile) {
      errors.push(`${name}: not a regular file`);
    }
  }
}

/** マニフェストの JSON を作る。誤りがあれば、text は undefined。UsageError を投げることがある。 */
export function buildManifest(dir: string, version: string, commit: string, sdcc: string): ManifestResult {
  const errors: string[] = [];
  checkArguments(version, commit, sdcc, errors);
  checkDirectory(dir, errors);
  if (errors.length > 0) {
    return { errors };
  }
  const files = [...DIST_FILES].sort(byBytes).map((path): ManifestFile => {
    let content: Buffer;
    try {
      content = readFileSync(join(dir, path));
    } catch {
      throw new UsageError(`cannot read: ${join(dir, path)}`);
    }
    return { path, size: content.length, sha256: createHash('sha256').update(content).digest('hex') };
  });
  const manifest: Manifest = { name: 'lrexos', version, commit, sdcc, files };
  return { text: `${JSON.stringify(manifest, null, 2)}\n`, errors };
}

function main(argv: readonly string[]): number {
  if (argv.length !== 4) {
    process.stderr.write('usage: node tools/manifest.ts <dist-dir> <version> <commit> <sdcc-version>\n');
    return 2;
  }
  const [dir = '', version = '', commit = '', sdcc = ''] = argv;
  const out = join(dir, MANIFEST_NAME);
  let result: ManifestResult;
  try {
    result = buildManifest(dir, version, commit, sdcc);
  } catch (error) {
    process.stderr.write(`manifest: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  if (result.text === undefined) {
    for (const error of result.errors) {
      process.stderr.write(`manifest: ${error}\n`);
    }
    return 1;
  }
  try {
    // 確かめた時には無かったので、新しく作る（wx）。ほかが作っていたら、それを消さずに失敗する。
    writeFileSync(out, result.text, { flag: 'wx' });
  } catch (error) {
    process.stderr.write(`manifest: cannot write: ${out}\n`);
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      try {
        rmSync(out, { force: true });
      } catch {
        process.stderr.write(`manifest: cannot remove the partly written file: ${out}\n`);
      }
    }
    return 2;
  }
  process.stdout.write(`${out}: lrexos ${version} ${commit}, ${DIST_FILES.length} files\n`);
  return 0;
}

/**
 * この道具を直接動かしたか。make dist は、一時のディレクトリ（macOS の $TMPDIR は、シンボリックリンクの
 * /var の下）の中のこの道具を、絶対パスで動かすので、実際のパスどうしで比べる（argv のパスはリンクをたどらず、
 * import.meta.url はたどる。比べ損なうと、何もせずに 0 で終わる）。
 */
function isMain(): boolean {
  const script = process.argv[1];
  if (script === undefined) {
    return false;
  }
  try {
    return realpathSync(script) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  process.exitCode = main(process.argv.slice(2));
}
