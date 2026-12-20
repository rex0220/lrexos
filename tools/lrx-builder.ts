// SPDX-License-Identifier: MIT
//
// アプリの実行形式 LRX を作る（docs/executable-format.md の 6.3、EF-08、EF-13。要件 EXE-07、BLD-02、BLD-05）。
//
// リンクの出力の Intel HEX（.ihx）と記号の一覧（.noi）から、ヘッダの値を決め、リンクの結果の並びと、
// OS のローダーと同じ条件（4 章の順 12・14・15・16）を検査して、ヘッダとイメージを書く。
//
//   node tools/lrx-builder.ts <app.ihx> <app.noi> <out.lrx> [stack]
//
// 終了コード: 0 = 作った、1 = 検査に失敗、2 = 使い方かファイルの誤り（tools/check-size.ts と同じ）。
// 1 と 2 のときは、出力先の前の .lrx を消す。同じ入力からは、いつも同じバイトの並びができる。
// Node 24 が、型を取り除いてそのまま動かす（docs/architecture.md の AD-11）。外部の部品は使わない。

import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseHexRecords } from './check-size.ts';

/** LRX の形式の版 1（include/lrexos/lrx.h と同じ値。テストが突き合わせる）。 */
export const LRX = {
  headerSize: 32,
  offsets: {
    magic: 0,
    format: 4,
    arch: 5,
    abi: 6,
    reserved0: 7,
    load: 8,
    entry: 10,
    imageSize: 12,
    bssSize: 14,
    stackSize: 16,
    reserved: 18,
  },
  magic: [0x4c, 0x52, 0x58, 0x1a],
  format: 1,
  archZ80: 1,
  abi: 1,
  load: 0x0100,
  limit: 0x9f00,
  stackMin: 64,
  stackDefault: 1024,
} as const;

/** イメージに入る領域と、BSS に入る領域（6.1 の順）。番地が決まった領域は、空でなければ誤り。 */
export const IMAGE_AREAS: readonly string[] = ['_CODE', '_HOME', '_INITIALIZER', '_GSINIT', '_GSFINAL'];
export const BSS_AREAS: readonly string[] = ['_DATA', '_INITIALIZED', '_BSEG', '_BSS', '_HEAP'];
export const FIXED_AREAS: readonly string[] = ['_CABS', '_DABS'];

/** ヘッダの値（2.2）。 */
export interface LrxHeader {
  readonly load: number;
  readonly entry: number;
  readonly imageSize: number;
  readonly bssSize: number;
  readonly stackSize: number;
}

export interface LrxInput {
  readonly ihx: string;
  readonly noi: string;
  /** スタックの大きさ（指定が無ければ 1,024）。 */
  readonly stack?: number;
}

export interface LrxResult {
  readonly errors: readonly string[];
  /** 誤りが無いときだけある。 */
  readonly header?: LrxHeader;
  readonly bytes?: Uint8Array;
}

interface Area {
  readonly name: string;
  readonly start: number;
  readonly size: number;
}

function hex(value: number): string {
  return `0x${value.toString(16).toUpperCase().padStart(4, '0')}`;
}

function range(start: number, end: number): string {
  return `${hex(start)}-${hex(end)}`;
}

function describe(area: Area): string {
  return `${area.name} (${range(area.start, area.start + area.size)})`;
}

/** 記号の一覧の `DEF <名前> 0x<16 進>` の行を読む。DEF で始まらない行（LOAD など）は読まない。 */
export function parseNoi(noi: string, errors: string[]): Map<string, number> {
  const symbols = new Map<string, number>();
  let lineNumber = 0;
  for (const line of noi.split(/\r\n|\r|\n/)) {
    lineNumber++;
    if (!/^DEF\s/.test(line)) {
      continue;
    }
    const match = /^DEF\s+(\S+)\s+0x([0-9A-Fa-f]+)\s*$/.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) {
      errors.push(`noi: line ${lineNumber}: not a symbol definition`);
      continue;
    }
    const value = Number.parseInt(match[2], 16);
    if (value > 0xffff) {
      // Z80 の番地に収まらない値（イメージの場所を、検査の前に大きく取らない。EF-08）
      errors.push(`noi: ${match[1]} is not a 16-bit value (0x${match[2]})`);
      continue;
    }
    const before = symbols.get(match[1]);
    if (before !== undefined && before !== value) {
      errors.push(`noi: ${match[1]} has two values (${hex(before)} and ${hex(value)})`);
    }
    symbols.set(match[1], value);
  }
  return symbols;
}

/**
 * OS のローダーと同じ条件（4 章の順 12・14・15・16）。tools と OS で結果がそろうことを、Z80 の実行テストが
 * 確かめる（tests/z80/program.test.ts）。誤りの文の一覧を返す（空なら OS は受け付ける）。
 */
export function checkHeader(header: LrxHeader): string[] {
  const errors: string[] = [];
  if (header.load !== LRX.load) {
    errors.push(`load: s__CODE is ${hex(header.load)}, not ${hex(LRX.load)}`); // 順 12
  }
  if (header.entry < header.load || header.entry - header.load >= header.imageSize) {
    errors.push(`entry: _start (${hex(header.entry)}) is not in the image (${range(header.load, header.load + Math.max(header.imageSize, 0))})`); // 順 14
  }
  if (header.stackSize < LRX.stackMin) {
    errors.push(`stack: ${header.stackSize} B is less than ${LRX.stackMin} B`); // 順 15
  }
  const end = header.load + header.imageSize + header.bssSize + header.stackSize;
  if (end > LRX.limit) {
    errors.push(`size: load + image + bss + stack is ${hex(end)}, more than ${hex(LRX.limit)}`); // 順 16
  }
  return errors;
}

/** 検査して、LRX のバイトの並びを作る（6.3）。 */
export function buildLrx(input: LrxInput): LrxResult {
  const errors: string[] = [];
  const symbols = parseNoi(input.noi, errors);
  const records = parseHexRecords(input.ihx, errors);

  // ---- 記号 ----
  const value = (name: string): number | undefined => {
    const found = symbols.get(name);
    if (found === undefined) {
      errors.push(`symbol: ${name} is missing`);
    }
    return found;
  };
  const start = value('_start');
  const areas = new Map<string, Area>();
  for (const name of [...IMAGE_AREAS, ...BSS_AREAS, ...FIXED_AREAS]) {
    const areaStart = value(`s_${name}`);
    const areaSize = value(`l_${name}`);
    if (areaStart !== undefined && areaSize !== undefined) {
      areas.set(name, { name, start: areaStart, size: areaSize });
    }
  }
  const code = areas.get('_CODE');
  const data = areas.get('_DATA');
  if (errors.length > 0 || start === undefined || code === undefined || data === undefined) {
    return { errors };
  }
  const area = (name: string): Area => areas.get(name) ?? { name, start: 0, size: 0 };

  // ---- ヘッダの値 ----
  const load = code.start;
  const imageEnd = data.start;
  let bssEnd = imageEnd;
  for (const name of BSS_AREAS) {
    bssEnd = Math.max(bssEnd, area(name).start + area(name).size);
  }
  const header: LrxHeader = {
    load,
    entry: start,
    imageSize: imageEnd - load,
    bssSize: bssEnd - imageEnd,
    stackSize: input.stack ?? LRX.stackDefault,
  };

  // ---- 入口の位置（lrx-builder だけの検査。EF-08）----
  if (start !== code.start) {
    errors.push(`entry: _start (${hex(start)}) is not at the start of _CODE (${hex(code.start)})`);
  }
  if (code.size === 0) {
    errors.push('entry: _CODE is empty');
  }

  // ---- 並び ----
  for (const name of IMAGE_AREAS) {
    const a = area(name);
    if (a.start < load || a.start + a.size > imageEnd) {
      errors.push(`order: ${describe(a)} is not between load (${hex(load)}) and s__DATA (${hex(imageEnd)})`);
    }
  }
  for (const name of BSS_AREAS) {
    const a = area(name);
    if (a.start < imageEnd) {
      errors.push(`order: ${describe(a)} is before s__DATA (${hex(imageEnd)})`);
    }
  }

  // ---- 重なり（長さが 0 の領域は除く）----
  const placed = [...IMAGE_AREAS, ...BSS_AREAS].map(area).filter((a) => a.size > 0);
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i];
      const b = placed[j];
      if (a !== undefined && b !== undefined && a.start < b.start + b.size && b.start < a.start + a.size) {
        errors.push(`overlap: ${describe(a)} and ${describe(b)}`);
      }
    }
  }
  const initializer = area('_INITIALIZER');
  if (initializer.start < load || initializer.start + initializer.size > imageEnd) {
    errors.push(`overlap: ${describe(initializer)} is not in the image (${range(load, imageEnd)})`);
  }
  const initialized = area('_INITIALIZED');
  if (initialized.start < imageEnd || initialized.start + initialized.size > bssEnd) {
    errors.push(`overlap: ${describe(initialized)} is not in the BSS (${range(imageEnd, bssEnd)})`);
  }

  // ---- イメージの連続: 記録が load から s__DATA の手前までを、すき間も重なりも無く埋める ----
  const image = new Uint8Array(Math.max(imageEnd - load, 0));
  let next = load;
  for (const record of [...records].sort((a, b) => a.address - b.address || a.line - b.line)) {
    const end = record.address + record.length;
    if (record.address < load || end > imageEnd) {
      errors.push(`image: the record at ${hex(record.address)} (line ${record.line}) is outside the image (${range(load, imageEnd)})`);
      continue;
    }
    if (record.address < next) {
      errors.push(`image: the record at ${hex(record.address)} (line ${record.line}) overlaps another record`);
    } else if (record.address > next) {
      errors.push(`image: no record for ${range(next, record.address)}`);
    }
    image.set(record.data, record.address - load);
    next = Math.max(next, end);
  }
  if (next < imageEnd) {
    errors.push(`image: no record for ${range(next, imageEnd)}`);
  }

  // ---- 初期値・実行されないコード・番地が決まった領域 ----
  if (initializer.size !== initialized.size) {
    errors.push(`initializer: l__INITIALIZER (${initializer.size}) and l__INITIALIZED (${initialized.size}) differ`);
  }
  for (const name of ['_GSINIT', '_GSFINAL']) {
    if (area(name).size !== 0) {
      errors.push(`gsinit: ${name} is not empty (${area(name).size} B); crt0 does not run it`);
    }
  }
  for (const name of FIXED_AREAS) {
    if (area(name).size !== 0) {
      errors.push(`absolute: ${name} is not empty (${area(name).size} B); it is not in the LRX`);
    }
  }

  // ---- OS の検査（順 12 は「読み込む番地」と同じ条件なので、文は 1 つにする）----
  errors.push(...checkHeader(header));

  if (errors.length > 0) {
    return { errors };
  }
  return { errors, header, bytes: encodeLrx(header, image) };
}

/** ヘッダ（32 バイト）とイメージを並べる。予約は 0。 */
export function encodeLrx(header: LrxHeader, image: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(LRX.headerSize + image.length);
  const put16 = (offset: number, value: number): void => {
    bytes[offset] = value & 0xff;
    bytes[offset + 1] = (value >> 8) & 0xff;
  };
  bytes.set(LRX.magic, LRX.offsets.magic);
  bytes[LRX.offsets.format] = LRX.format;
  bytes[LRX.offsets.arch] = LRX.archZ80;
  bytes[LRX.offsets.abi] = LRX.abi;
  put16(LRX.offsets.load, header.load);
  put16(LRX.offsets.entry, header.entry);
  put16(LRX.offsets.imageSize, header.imageSize);
  put16(LRX.offsets.bssSize, header.bssSize);
  put16(LRX.offsets.stackSize, header.stackSize);
  bytes.set(image, LRX.headerSize);
  return bytes;
}

/** 成功したときに出す 1 行（EF-13）。 */
export function summary(out: string, header: LrxHeader): string {
  return (
    `${out}: load ${hex(header.load)} entry ${hex(header.entry)} image ${header.imageSize} B ` +
    `bss ${header.bssSize} B stack ${header.stackSize} B\n`
  );
}

function remove(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // 消せなくても、終了コードで知らせる
  }
}

function main(argv: readonly string[]): number {
  const [ihxPath, noiPath, outPath, stackText, ...rest] = argv;
  if (ihxPath === undefined || noiPath === undefined || outPath === undefined || rest.length > 0) {
    process.stderr.write('usage: node tools/lrx-builder.ts <app.ihx> <app.noi> <out.lrx> [stack]\n');
    if (outPath !== undefined) {
      remove(outPath);
    }
    return 2;
  }
  let stack: number = LRX.stackDefault;
  if (stackText !== undefined) {
    stack = /^[0-9]+$/.test(stackText) ? Number(stackText) : -1; // 先頭の 0 の数は問わない（EF-13）
    if (stack < 0 || stack > 0xffff) {
      process.stderr.write(`lrx-builder: the stack size must be a decimal number from 0 to 65535: ${stackText}\n`);
      remove(outPath);
      return 2;
    }
  }
  let result: LrxResult;
  try {
    result = buildLrx({ ihx: readFileSync(ihxPath, 'utf8'), noi: readFileSync(noiPath, 'utf8'), stack });
    if (result.bytes === undefined || result.header === undefined) {
      remove(outPath);
    } else {
      writeFileSync(outPath, result.bytes);
    }
  } catch (error) {
    remove(outPath);
    process.stderr.write(`lrx-builder: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  if (result.header === undefined) {
    for (const error of result.errors) {
      process.stderr.write(`lrx-builder: ${error}\n`);
    }
    return 1;
  }
  process.stdout.write(summary(outPath, result.header));
  return 0;
}

if (process.argv[1] !== undefined && process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
