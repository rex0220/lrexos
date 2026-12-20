// SPDX-License-Identifier: MIT
//
// 初期 FS のイメージ（build/rootfs.json）を作る（docs/architecture.md の AD-30。要件 FS-02、FS-05、FS-08、
// CMD-04。形は docs/hostfs-protocol.md の 9 章）。
//
//   node tools/fs-image.ts <out.json> <rootfs-dir> [<app.lrx>...]
//
// 1. 要件 FS-08 の 5 つのディレクトリ（/bin・/dev・/etc・/home・/tmp）を、いつも作る。
// 2. rootfs のディレクトリの中のディレクトリと通常のファイルを、同じパスに置く（シンボリックリンクは
//    たどらず、誤りにする。rootfs/bin と rootfs/dev も誤り）。
// 3. 渡された .lrx を、名前から .lrx を除いて /bin に置く。
//
// 名前は、ホストのファイルシステムのバイト列のまま使う（Unicode の正規化をしない）。書き出しは 9.2 の
// 正規の形（HP-10）。終了コード: 0 = 作った、1 = 検査に失敗、2 = 使い方かファイルの誤り（lrx-builder.ts と
// 同じ）。1 と 2 のときは、前の出力を消す。文は英語（AD-21）。外部の部品は使わない（AD-11）。

import { lstatSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** 要件 FS-08 のディレクトリ。道具がいつも作る（git は空のディレクトリを持てない）。 */
export const SKELETON: readonly string[] = ['/bin', '/dev', '/etc', '/home', '/tmp'];

/** 要件 FS-02・FS-05 の上限（docs/hostfs-protocol.md の 7 章）。 */
export const LIMITS = {
  nameBytes: 63,
  pathBytes: 127,
  depth: 16,
  fileBytes: 1_048_576,
  totalBytes: 4_194_304,
  entries: 1_024,
} as const;

/** イメージの 1 つのエントリー。path は FS の中の絶対パスのバイト列、content はファイルの中身（ディレクトリは無し）。 */
export interface FsEntry {
  readonly path: Buffer;
  readonly content?: Buffer;
  /** 誤りの文に出す、もとの場所（ホストのパス、または「the initial FS」）。 */
  readonly origin: string;
}

export interface FsImageResult {
  /** 作ったイメージ（誤りがあれば undefined）。 */
  readonly text?: string;
  readonly entries: readonly FsEntry[];
  readonly errors: readonly string[];
}

/** 使い方かファイルの誤り（終了コード 2）。 */
export class UsageError extends Error {}

const UTF8 = new TextDecoder('utf-8', { fatal: true });

function show(bytes: Buffer): string {
  // 誤りの文に出すだけなので、正しくないバイトは置き換えて見せる
  return new TextDecoder('utf-8').decode(bytes);
}

function join(parent: Buffer, name: Buffer): Buffer {
  return Buffer.concat([parent, Buffer.from('/'), name]);
}

/** 1 つの名前の規則（要件 FS-02）。誤りの理由か、undefined を返す。 */
export function checkName(name: Buffer): string | undefined {
  try {
    UTF8.decode(name);
  } catch {
    return 'the name is not valid UTF-8';
  }
  if (name.length === 0 || name.length > LIMITS.nameBytes) {
    return `the name must be 1 to ${LIMITS.nameBytes} bytes (${name.length})`;
  }
  if (name.some((byte) => byte < 0x20 || byte === 0x7f || byte === 0x2f)) {
    return 'the name has a control character or "/"';
  }
  const text = name.toString('latin1');
  if (text === '.' || text === '..') {
    return 'the name must not be "." or ".."';
  }
  return undefined;
}

/**
 * rootfs のディレクトリと .lrx の一覧から、エントリーを集める（並びはまだ決めない）。
 * ファイルを読めない・引数の誤りは UsageError を投げる。規則の誤りは errors に足す。
 */
export function collect(rootfs: string, apps: readonly string[], errors: string[]): FsEntry[] {
  const entries: FsEntry[] = SKELETON.map((path) => ({ path: Buffer.from(path), origin: 'the initial FS' }));
  let rootStat;
  try {
    rootStat = statSync(rootfs);
  } catch {
    throw new UsageError(`cannot read the directory: ${rootfs}`);
  }
  if (!rootStat.isDirectory()) {
    throw new UsageError(`not a directory: ${rootfs}`);
  }
  const walk = (host: Buffer, path: Buffer, top: boolean): void => {
    let names: Buffer[];
    try {
      names = readdirSync(host, { encoding: 'buffer' });
    } catch {
      throw new UsageError(`cannot read the directory: ${show(host)}`);
    }
    for (const name of names.sort(Buffer.compare)) {
      const hostPath = join(host, name);
      const fsPath = join(path, name);
      const origin = show(hostPath);
      let info;
      try {
        info = lstatSync(hostPath);
      } catch {
        throw new UsageError(`cannot read: ${origin}`);
      }
      const fixed = top && SKELETON.includes(show(fsPath));
      if (top && (show(fsPath) === '/bin' || show(fsPath) === '/dev')) {
        errors.push(`${origin}: ${show(fsPath)} must not come from the rootfs directory (/bin is made from the apps, /dev must be empty)`);
      } else if (info.isDirectory()) {
        if (!fixed) {
          entries.push({ path: fsPath, origin });
        }
        walk(hostPath, fsPath, false);
      } else if (!info.isFile()) {
        errors.push(`${origin}: not a regular file or a directory`);
      } else if (fixed) {
        errors.push(`${origin}: ${show(fsPath)} must be a directory`);
      } else {
        let content: Buffer;
        try {
          content = readFileSync(hostPath);
        } catch {
          throw new UsageError(`cannot read: ${origin}`);
        }
        entries.push({ path: fsPath, content, origin });
      }
    }
  };
  walk(Buffer.from(rootfs), Buffer.alloc(0), true);
  for (const app of apps) {
    const name = /(?:^|\/)([^/]+)\.lrx$/.exec(app)?.[1];
    if (name === undefined) {
      throw new UsageError(`an app must be a .lrx file: ${app}`);
    }
    let content: Buffer;
    try {
      content = readFileSync(app);
    } catch {
      throw new UsageError(`cannot read: ${app}`);
    }
    entries.push({ path: Buffer.from(`/bin/${name}`), content, origin: app });
  }
  return entries;
}

/** エントリーの規則と上限（要件 FS-02・FS-05）を検査し、誤りを errors に足す。 */
export function check(entries: readonly FsEntry[], errors: string[]): void {
  const seen = new Set<string>();
  let total = 0;
  for (const entry of entries) {
    const at = `${entry.origin}: ${show(entry.path)}`;
    const key = entry.path.toString('latin1');
    if (seen.has(key)) {
      errors.push(`${at}: the path is used twice`);
    }
    seen.add(key);
    const names = key.split('/').slice(1).map((name) => Buffer.from(name, 'latin1'));
    for (const name of names) {
      const problem = checkName(name);
      if (problem !== undefined) {
        errors.push(`${at}: ${problem}`);
        break;
      }
    }
    if (entry.path.length > LIMITS.pathBytes) {
      errors.push(`${at}: the path is longer than ${LIMITS.pathBytes} bytes (${entry.path.length})`);
    }
    // 深さの上限は、ディレクトリに当てる（16 段目のディレクトリの中のファイルは置ける。9.3 の 10）
    if (entry.content === undefined && names.length > LIMITS.depth) {
      errors.push(`${at}: the directory is deeper than ${LIMITS.depth} levels (${names.length})`);
    }
    if (entry.content !== undefined) {
      if (entry.content.length > LIMITS.fileBytes) {
        errors.push(`${at}: the file is larger than ${LIMITS.fileBytes} bytes (${entry.content.length})`);
      }
      total += entry.content.length;
    }
  }
  if (entries.length > LIMITS.entries) {
    errors.push(`the initial FS has more than ${LIMITS.entries} entries (${entries.length})`);
  }
  if (total > LIMITS.totalBytes) {
    errors.push(`the files are larger than ${LIMITS.totalBytes} bytes in total (${total})`);
  }
}

/** JSON の文字列の中身にする（9.2。`"`・`\` と制御文字だけをエスケープする）。 */
function escapeJson(text: string): string {
  return text.replace(/["\\\u0000-\u001f]/g, (c) =>
    c === '"' || c === '\\' ? `\\${c}` : `\\u00${c.charCodeAt(0).toString(16).padStart(2, '0')}`,
  );
}

/** 正規の形（docs/hostfs-protocol.md の 9.2）に書き出す。エントリーはパスのバイト順に並べる。 */
export function serialize(entries: readonly FsEntry[]): string {
  const sorted = [...entries].sort((a, b) => Buffer.compare(a.path, b.path));
  const lines = sorted.map(({ path, content }) => {
    const head = `    {"path": "${escapeJson(UTF8.decode(path))}", "type": `;
    return content === undefined ? `${head}"dir"}` : `${head}"file", "content": "${content.toString('base64')}"}`;
  });
  return `{\n  "format": "lrexos-fs",\n  "version": 1,\n  "entries": [\n${lines.join(',\n')}\n  ]\n}\n`;
}

/** rootfs のディレクトリと .lrx の一覧から、イメージを作る。UsageError を投げることがある。 */
export function buildFsImage(rootfs: string, apps: readonly string[]): FsImageResult {
  const errors: string[] = [];
  const entries = collect(rootfs, apps, errors);
  if (errors.length === 0) {
    check(entries, errors);
  }
  return errors.length === 0 ? { text: serialize(entries), entries, errors } : { entries, errors };
}

function remove(path: string): void {
  rmSync(path, { force: true });
}

function main(argv: readonly string[]): number {
  const [outPath, rootfs, ...apps] = argv;
  if (outPath === undefined || rootfs === undefined) {
    process.stderr.write('usage: node tools/fs-image.ts <out.json> <rootfs-dir> [<app.lrx>...]\n');
    if (outPath !== undefined) {
      remove(outPath);
    }
    return 2;
  }
  let result: FsImageResult;
  try {
    result = buildFsImage(rootfs, apps);
    if (result.text === undefined) {
      remove(outPath);
    } else {
      writeFileSync(outPath, result.text);
    }
  } catch (error) {
    remove(outPath);
    process.stderr.write(`fs-image: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  if (result.text === undefined) {
    for (const error of result.errors) {
      process.stderr.write(`fs-image: ${error}\n`);
    }
    return 1;
  }
  const files = result.entries.filter((entry) => entry.content !== undefined);
  const bytes = files.reduce((sum, entry) => sum + (entry.content?.length ?? 0), 0);
  process.stdout.write(`${outPath}: ${result.entries.length} entries, ${files.length} files, ${bytes} B\n`);
  return 0;
}

if (process.argv[1] !== undefined && process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
