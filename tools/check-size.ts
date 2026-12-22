// SPDX-License-Identifier: MIT
//
// OS の配置と大きさの検査（docs/architecture.md の 2.3。要件 MEM-01、MEM-02、BLD-05、MSR-01）。
//
// リンカーのマップ（.map）から各領域の始まりと大きさを読み、記号の一覧（.noi）と突き合わせ、
// OS のイメージ（Intel HEX）の記録の番地・重なり・欠けと合わせて検査する。結果を、報告の文にまとめる。
//
//   node tools/check-size.ts <lrexos.map> <lrexos.noi> <lrexos.ihx> <size.txt> [版]
//
// 終了コード: 0 = 合格（警告があってもよい）、1 = 検査に失敗、2 = 使い方かファイルの誤り。
// 報告は画面に出す。<size.txt> には、合格のときだけ書く（失敗のときは、前のファイルも消す）。
// Node 24 が、型を取り除いてそのまま動かす（docs/architecture.md の AD-11）。外部の部品は使わない。

import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** メモリの配置（docs/architecture.md の 2.1。終わりは、最後のバイトの次の番地）。 */
export const LAYOUT = {
  page0Start: 0x0000,
  page0End: 0x0100,
  codeStart: 0xA000,
  codeEnd: 0xF000,
  dataStart: 0xF000,
  dataEnd: 0xFC00,
  stackStart: 0xFC00,
  stackEnd: 0x10000,
} as const;

/** OS の大きさの目標と上限（要件 MEM-02）。 */
export const SIZE_TARGET = 16 * 1024;
export const SIZE_LIMIT = 24 * 1024;

/** コードと定数の領域と、変数の領域（SDCC の領域の名前）。 */
export const CODE_AREAS: readonly string[] = ['_CODE', '_HOME', '_INITIALIZER', '_GSINIT', '_GSFINAL'];
export const DATA_AREAS: readonly string[] = ['_DATA', '_INITIALIZED', '_BSEG', '_BSS', '_HEAP'];

/** 0 ページの領域（ABS）。マップでは番地が 0 と出るので、イメージの記録で確かめる。 */
const HEADER_AREA = /^_HEADER\d*$/;

export interface Area {
  readonly name: string;
  readonly start: number;
  readonly size: number;
}

export interface HexRecord {
  readonly address: number;
  readonly length: number;
  /** 記録のデータ（length バイト。tools/lrx-builder.ts がイメージを組み立てる）。 */
  readonly data: readonly number[];
  /** ファイルの中の行（1 から。誤りの文に書く）。 */
  readonly line: number;
}

export interface SizeInput {
  readonly map: string;
  readonly noi: string;
  readonly ihx: string;
  /** 報告の 1 行目に書く版（VERSION の中身）。 */
  readonly version?: string;
}

export interface SizeResult {
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  /** コードと定数（バイト）。 */
  readonly code: number;
  /** 変数（バイト）。 */
  readonly data: number;
  /** スタック（固定。バイト）。 */
  readonly stack: number;
  /** OS の大きさ（コードと定数 ＋ 変数 ＋ スタック。0 ページは除く）。 */
  readonly total: number;
  /** build/size.txt に書く文。 */
  readonly report: string;
}

function hex(value: number): string {
  return `0x${value.toString(16).toUpperCase().padStart(4, '0')}`;
}

/** マップの「s__<領域>」「l__<領域>」の記号（領域の始まりと大きさ）を読む。 */
function parseBoundarySymbols(text: string, pattern: RegExp, errors: string[], source: string): Map<string, number> {
  const symbols = new Map<string, number>();
  for (const line of text.split(/\r?\n/)) {
    const match = pattern.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) {
      continue;
    }
    const [name, value] = source === 'map' ? [match[2], match[1]] : [match[1], match[2]];
    const number = Number.parseInt(value, 16);
    const before = symbols.get(name);
    if (before !== undefined && before !== number) {
      errors.push(`${source}: ${name} has two values (${hex(before)} and ${hex(number)})`);
    }
    symbols.set(name, number);
  }
  return symbols;
}

/** マップの領域の表の行（名前・番地・大きさ）を読む。大きさが 0 の領域は、行が無いことがある。 */
function parseAreaLines(map: string): Area[] {
  const areas: Area[] = [];
  for (const line of map.split(/\r?\n/)) {
    const match = /^(\S+)\s+([0-9A-Fa-f]{8})\s+([0-9A-Fa-f]{8})\s+=\s+\d+\.\s+bytes\s+\(/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined && match[3] !== undefined) {
      areas.push({ name: match[1], start: Number.parseInt(match[2], 16), size: Number.parseInt(match[3], 16) });
    }
  }
  return areas;
}

/**
 * 行の前後の、空白とタブだけを除く（NBSP などは除かない。String.prototype.trim と違う）。
 * 両端から数えるので、行の途中に長い空白があっても、行の長さに比例した手間で済む。
 */
function trimBlanks(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && (text[start] === ' ' || text[start] === '\t')) {
    start++;
  }
  while (end > start && (text[end - 1] === ' ' || text[end - 1] === '\t')) {
    end--;
  }
  return text.slice(start, end);
}

/** Intel HEX のデータの記録（番地・長さ・データ）を読む。16 ビットの番地の記録だけを受ける。 */
export function parseHexRecords(ihx: string, errors: string[]): HexRecord[] {
  const records: HexRecord[] = [];
  let ended = false;
  let lineNumber = 0;
  // 行の分け方と、行の前後から除く文字は、Z80-Lens のローダー（src/loader/intel-hex.ts）と同じにする:
  // BOM はファイルの先頭だけで除く。改行は CR LF・CR・LF。行の前後から除くのは、空白とタブだけ。
  const source = ihx.startsWith('\uFEFF') ? ihx.slice(1) : ihx;
  for (const raw of source.split(/\r\n|\r|\n/)) {
    lineNumber++;
    const line = trimBlanks(raw);
    if (line === '') {
      continue;
    }
    if (ended) {
      errors.push(`ihx: line ${lineNumber}: a record follows the end-of-file record`);
      break;
    }
    if (!/^:([0-9A-Fa-f]{2})+$/.test(line) || line.length < 11) {
      errors.push(`ihx: line ${lineNumber}: not an Intel HEX record`);
      continue;
    }
    const bytes: number[] = [];
    for (let at = 1; at < line.length; at += 2) {
      bytes.push(Number.parseInt(line.slice(at, at + 2), 16));
    }
    const length = bytes[0] ?? 0;
    const address = ((bytes[1] ?? 0) << 8) | (bytes[2] ?? 0);
    const type = bytes[3] ?? 0;
    if (bytes.length !== length + 5) {
      errors.push(`ihx: line ${lineNumber}: the record length does not match`);
      continue;
    }
    if ((bytes.reduce((sum, byte) => sum + byte, 0) & 0xFF) !== 0) {
      errors.push(`ihx: line ${lineNumber}: bad checksum`);
      continue;
    }
    if (type === 0x01) {
      if (length !== 0) {
        errors.push(`ihx: line ${lineNumber}: the end-of-file record has data`);
      }
      ended = true;
    } else if (type === 0x00) {
      if (length > 0) {
        records.push({ address, length, data: bytes.slice(4, 4 + length), line: lineNumber });
      }
    } else {
      errors.push(`ihx: line ${lineNumber}: record type ${type} is not expected in a 64 KiB image`);
    }
  }
  if (!ended) {
    errors.push('ihx: the end-of-file record is missing');
  }
  return records;
}

function within(start: number, end: number, low: number, high: number): boolean {
  return start >= low && end <= high;
}

/** 配置と大きさを検査する（docs/architecture.md の 2.3 の表）。 */
export function checkSize(input: SizeInput): SizeResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  // ---- マップ: 領域の始まり（s__）と大きさ（l__）----
  const mapSymbols = parseBoundarySymbols(input.map, /^\s+([0-9A-Fa-f]{8})\s+([sl]__\S+)\s*$/, errors, 'map');
  const names = new Set<string>();
  for (const symbol of mapSymbols.keys()) {
    names.add(symbol.slice(2)); // 「s_」「l_」を除く（領域の名前は _CODE など）
  }
  const areas = new Map<string, Area>();
  for (const name of names) {
    const start = mapSymbols.get(`s_${name}`);
    const size = mapSymbols.get(`l_${name}`);
    if (start === undefined || size === undefined) {
      errors.push(`map: area ${name} has no ${start === undefined ? 's_' : 'l_'}${name} symbol`);
      continue;
    }
    areas.set(name, { name, start, size });
  }
  if (!areas.has('_CODE') || !areas.has('_DATA')) {
    errors.push('map: _CODE or _DATA is not found (is this a linker map of the OS?)');
  }

  // ---- マップの領域の表の行と、記号が合うこと ----
  for (const line of parseAreaLines(input.map)) {
    const area = areas.get(line.name);
    if (area === undefined) {
      if (line.size !== 0) {
        errors.push(`map: area ${line.name} (${line.size} B) has no s__/l__ symbols`);
      }
    } else if (HEADER_AREA.test(line.name)) {
      // ABS の領域は、表の番地が実際の置き場所を示さないので、大きさだけを比べる
      if (area.size !== line.size) {
        errors.push(`map: area ${line.name}: the table says ${line.size} B, the symbols say ${area.size} B`);
      }
    } else if (area.start !== line.start || area.size !== line.size) {
      errors.push(
        `map: area ${line.name}: the table says ${hex(line.start)}+${line.size}, the symbols say ${hex(area.start)}+${area.size}`,
      );
    }
  }

  // ---- 記号の一覧（.noi）との突き合わせ: 両方にある境界の記号が同じ値であること ----
  const noiSymbols = parseBoundarySymbols(input.noi, /^DEF\s+([sl]__\S+)\s+0x([0-9A-Fa-f]+)\s*$/, errors, 'noi');
  if (!noiSymbols.has('s__CODE') || !noiSymbols.has('l__CODE')) {
    errors.push('noi: s__CODE or l__CODE is not found (is this the symbol list of the OS?)');
  }
  for (const [symbol, value] of noiSymbols) {
    const mapped = mapSymbols.get(symbol);
    if (mapped !== undefined && mapped !== value) {
      errors.push(`noi: ${symbol} is ${hex(value)}, but the map says ${hex(mapped)}`);
    }
  }

  // ---- 領域ごとの検査 ----
  const placed: Area[] = [];
  let header = 0;
  let code = 0;
  let data = 0;
  for (const area of areas.values()) {
    const end = area.start + area.size;
    if (CODE_AREAS.includes(area.name)) {
      code += area.size;
      placed.push(area);
      if (!within(area.start, end, LAYOUT.codeStart, LAYOUT.codeEnd)) {
        errors.push(
          `code: area ${area.name} (${hex(area.start)}-${hex(end)}) is outside ${hex(LAYOUT.codeStart)}-${hex(LAYOUT.codeEnd)}`,
        );
      }
    } else if (DATA_AREAS.includes(area.name)) {
      data += area.size;
      placed.push(area);
      if (!within(area.start, end, LAYOUT.dataStart, LAYOUT.dataEnd)) {
        errors.push(
          `data: area ${area.name} (${hex(area.start)}-${hex(end)}) is outside ${hex(LAYOUT.dataStart)}-${hex(LAYOUT.dataEnd)}`,
        );
      }
    } else if (HEADER_AREA.test(area.name)) {
      header += area.size;
    } else if (area.size !== 0) {
      errors.push(`area: unexpected area ${area.name} (${hex(area.start)}, ${area.size} B)`);
    }
  }

  // ---- 領域の重なり（大きさが 0 の領域は、重ならない）----
  const occupied = placed.filter((area) => area.size > 0).sort((a, b) => a.start - b.start);
  for (let index = 1; index < occupied.length; index++) {
    const before = occupied[index - 1];
    const area = occupied[index];
    if (before !== undefined && area !== undefined && area.start < before.start + before.size) {
      errors.push(
        `overlap: ${before.name} (${hex(before.start)}-${hex(before.start + before.size)}) and ${area.name} (${hex(area.start)}-${hex(area.start + area.size)})`,
      );
    }
  }

  // ---- イメージの記録: 0 ページと、コードと定数の区間の中だけにあること ----
  const records = parseHexRecords(input.ihx, errors);
  let page0Bytes = 0;
  let codeBytes = 0;
  for (const record of records) {
    const end = record.address + record.length;
    if (within(record.address, end, LAYOUT.page0Start, LAYOUT.page0End)) {
      page0Bytes += record.length;
    } else if (within(record.address, end, LAYOUT.codeStart, LAYOUT.codeEnd)) {
      codeBytes += record.length;
    } else {
      errors.push(
        `image: record ${hex(record.address)}-${hex(end)} is outside page 0 (${hex(LAYOUT.page0Start)}-${hex(LAYOUT.page0End)}) and the code (${hex(LAYOUT.codeStart)}-${hex(LAYOUT.codeEnd)})`,
      );
    }
  }
  if (records.length === 0) {
    errors.push('image: no data record');
  }

  // ---- イメージの記録の重なり（0 ページの ABS の領域の重なりも、ここで見つかる）----
  // 番地の順に並べ、それまでの記録のいちばん先の終わりより手前で始まる記録を、重なりとする。
  const ordered = [...records].sort((a, b) => a.address - b.address || a.line - b.line);
  let reach: HexRecord | undefined;
  for (const record of ordered) {
    if (reach !== undefined && record.address < reach.address + reach.length) {
      errors.push(
        `image: overlap: records ${hex(reach.address)}-${hex(reach.address + reach.length)} (line ${reach.line}) and ${hex(record.address)}-${hex(record.address + record.length)} (line ${record.line})`,
      );
    }
    if (reach === undefined || record.address + record.length > reach.address + reach.length) {
      reach = record;
    }
  }

  // ---- イメージの欠け: マップにあるコードと定数が、すべて記録にあること ----
  if (records.length > 0) {
    // 0 ページの領域は、マップでは番地が分からないので、大きさの合計で比べる
    if (page0Bytes !== header) {
      errors.push(`image: page 0 has ${page0Bytes} B, but the _HEADER areas have ${header} B`);
    }
    for (const area of occupied) {
      const end = area.start + area.size;
      if (!CODE_AREAS.includes(area.name) || !within(area.start, end, LAYOUT.codeStart, LAYOUT.codeEnd)) {
        continue; // 変数には記録が無い。区間の外の領域は、上で誤りにした
      }
      let next = area.start; // ここまでは、記録がある
      for (const { address, length } of ordered) {
        if (address > next && next < end) {
          errors.push(`image: no record for ${hex(next)}-${hex(Math.min(address, end))} (${area.name})`);
        }
        next = Math.max(next, address + length);
      }
      if (next < end) {
        errors.push(`image: no record for ${hex(next)}-${hex(end)} (${area.name})`);
      }
    }
  }

  // ---- OS の大きさ（要件 MEM-02）----
  const stack = LAYOUT.stackEnd - LAYOUT.stackStart;
  const total = code + data + stack;
  if (total > SIZE_LIMIT) {
    errors.push(`size: the OS is ${total} B, over the limit of ${SIZE_LIMIT} B (24 KiB)`);
  } else if (total > SIZE_TARGET) {
    warnings.push(`size: the OS is ${total} B, over the target of ${SIZE_TARGET} B (16 KiB)`);
  }

  // ---- 報告 ----
  const lines: string[] = [];
  lines.push(`LrexOS${input.version === undefined ? '' : ` ${input.version}`} size report`);
  lines.push('');
  lines.push('area            start   end     size');
  for (const area of [...placed].sort((a, b) => a.start - b.start || b.size - a.size || a.name.localeCompare(b.name))) {
    lines.push(
      `${area.name.padEnd(14)}  ${hex(area.start)}  ${hex(area.start + area.size)}  ${String(area.size).padStart(5)}`,
    );
  }
  lines.push('');
  const codeRoom = LAYOUT.codeEnd - LAYOUT.codeStart;
  const dataRoom = LAYOUT.dataEnd - LAYOUT.dataStart;
  lines.push(`code and constants  ${String(code).padStart(6)} B  of ${codeRoom} B (${hex(LAYOUT.codeStart)}-${hex(LAYOUT.codeEnd)})`);
  lines.push(`variables           ${String(data).padStart(6)} B  of ${dataRoom} B (${hex(LAYOUT.dataStart)}-${hex(LAYOUT.dataEnd)})`);
  lines.push(`stack (fixed)       ${String(stack).padStart(6)} B`);
  lines.push(`total               ${String(total).padStart(6)} B  target ${SIZE_TARGET} B, limit ${SIZE_LIMIT} B`);
  lines.push('');
  lines.push(`image: page 0 ${page0Bytes} B, code and constants ${codeBytes} B`);
  for (const warning of warnings) {
    lines.push(`warning: ${warning}`);
  }
  for (const error of errors) {
    lines.push(`error: ${error}`);
  }
  lines.push(`result: ${errors.length > 0 ? 'FAILED' : warnings.length > 0 ? 'OK (with warnings)' : 'OK'}`);

  return { errors, warnings, code, data, stack, total, report: `${lines.join('\n')}\n` };
}

function main(argv: readonly string[]): number {
  const [mapPath, noiPath, ihxPath, outPath, version] = argv;
  if (mapPath === undefined || noiPath === undefined || ihxPath === undefined || outPath === undefined) {
    process.stderr.write('usage: node tools/check-size.ts <map> <noi> <ihx> <size.txt> [version]\n');
    return 2;
  }
  let result: SizeResult;
  try {
    result = checkSize({
      map: readFileSync(mapPath, 'utf8'),
      noi: readFileSync(noiPath, 'utf8'),
      ihx: readFileSync(ihxPath, 'utf8'),
      ...(version === undefined ? {} : { version }),
    });
    // 報告のファイルは、合格のときだけ残す（失敗した検査の報告が、次の make に「できている」と見えないように）
    if (result.errors.length > 0) {
      rmSync(outPath, { force: true });
    } else {
      writeFileSync(outPath, result.report);
    }
  } catch (error) {
    // 検査が動かなかったときも、前の報告を残さない
    try {
      rmSync(outPath, { force: true });
    } catch {
      // 消せなくても、終了コード 2 で知らせる
    }
    process.stderr.write(`check-size: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  process.stdout.write(result.report);
  return result.errors.length > 0 ? 1 : 0;
}

if (process.argv[1] !== undefined && process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
