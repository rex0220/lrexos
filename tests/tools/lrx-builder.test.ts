// tools/lrx-builder.ts のテスト（docs/executable-format.md の 2 章・6.3、EF-08、EF-13。要件 EXE-02、EXE-07、BLD-02）。
// 作った記号の一覧（.noi）と Intel HEX で、ヘッダの値の決め方と、検査の表の 1 行ずつと、境界の値を確かめる。
// イメージの読み方は、Z80-Lens のローダー（@z80-lens/loader）と同じ結果になることを比べる（要件 REL-03）。
// OS のローダーとの結果のそろい（順 12・14・15・16）は、Z80 の実行テスト（tests/z80/program.test.ts）が確かめる。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseIntelHex } from '@z80-lens/loader';
import { afterAll, describe, expect, it } from 'vitest';
import { BSS_AREAS, FIXED_AREAS, IMAGE_AREAS, LRX, type LrxInput, buildLrx, checkHeader, parseNoi } from '../../tools/lrx-builder.ts';

// ---- 入力を作る道具 ----

/** 領域の始まりと長さ（名前は _CODE など）。 */
type Layout = Record<string, { start: number; size: number }>;

interface Sizes {
  readonly code?: number;
  readonly home?: number;
  readonly initializer?: number;
  readonly gsinit?: number;
  readonly gsfinal?: number;
  readonly data?: number;
  readonly initialized?: number;
  readonly bseg?: number;
  readonly bss?: number;
  readonly heap?: number;
}

/**
 * リンカーと同じ並び（6.1）の配置。既定は、確かめた SDCC の出力（初期値つきの変数が 2 バイトのアプリ）の形:
 * _CODE 0x0100（38 B）、_INITIALIZER 0x0126（2 B）、_DATA 0x0128（41 B）、_INITIALIZED 0x0151（2 B）。
 */
function layout(sizes: Sizes = {}): Layout {
  const result: Layout = {};
  let at = 0x0100;
  const order: [string, number][] = [
    ['_CODE', sizes.code ?? 0x26],
    ['_HOME', sizes.home ?? 0],
    ['_INITIALIZER', sizes.initializer ?? 2],
    ['_GSINIT', sizes.gsinit ?? 0],
    ['_GSFINAL', sizes.gsfinal ?? 0],
    ['_DATA', sizes.data ?? 0x29],
    ['_INITIALIZED', sizes.initialized ?? sizes.initializer ?? 2],
    ['_BSEG', sizes.bseg ?? 0],
    ['_BSS', sizes.bss ?? 0],
    ['_HEAP', sizes.heap ?? 0],
  ];
  for (const [name, size] of order) {
    result[name] = { start: at, size };
    at += size;
  }
  result._CABS = { start: 0, size: 0 };
  result._DABS = { start: 0, size: 0 };
  return result;
}

/** 記号の一覧（SDCC の .noi と同じ形。LOAD の行と、関数・変数の記号も入れる）。 */
function makeNoi(areas: Layout, start = 0x0100, extra: readonly string[] = []): string {
  const lines = ['DEF .__.ABS. 0x0'];
  for (const [name, area] of Object.entries(areas)) {
    lines.push(`DEF l_${name} 0x${area.size.toString(16)}`);
    lines.push(`DEF s_${name} 0x${area.start.toString(16)}`);
  }
  lines.push(`DEF _start 0x${start.toString(16)}`, 'DEF _main 0x103', ...extra, 'LOAD app.ihx');
  return `${lines.join('\n')}\n`;
}

function byteHex(value: number): string {
  return value.toString(16).toUpperCase().padStart(2, '0');
}

/** 1 つのデータの記録の行。 */
function record(address: number, data: readonly number[]): string {
  const bytes = [data.length, (address >> 8) & 0xff, address & 0xff, 0, ...data];
  const sum = bytes.reduce((total, byte) => total + byte, 0);
  return `:${bytes.map(byteHex).join('')}${byteHex(-sum & 0xff)}`;
}

/** イメージの i バイト目の値。 */
function imageByte(index: number): number {
  return (index * 13 + 5) & 0xff;
}

/** start から length バイトのイメージを、32 バイトずつの記録にした Intel HEX。 */
function makeIhx(start: number, length: number, chunk = 32): string {
  const lines: string[] = [];
  for (let at = 0; at < length; at += chunk) {
    const data: number[] = [];
    for (let i = at; i < Math.min(at + chunk, length); i++) {
      data.push(imageByte(i));
    }
    lines.push(record(start + at, data));
  }
  lines.push(':00000001FF');
  return `${lines.join('\n')}\n`;
}

/** 配置どおりの、正しい入力。 */
function input(areas: Layout = layout(), stack?: number): LrxInput {
  const load = areas._CODE?.start ?? 0;
  const end = areas._DATA?.start ?? 0;
  return { noi: makeNoi(areas, load), ihx: makeIhx(load, end - load), ...(stack === undefined ? {} : { stack }) };
}

function errors(value: LrxInput): readonly string[] {
  return buildLrx(value).errors;
}

/** 配置を 1 つ変える。 */
function moved(name: string, start: number, size?: number, base: Layout = layout()): Layout {
  const area = base[name];
  if (area === undefined) {
    throw new Error(`no area ${name}`);
  }
  return { ...base, [name]: { start, size: size ?? area.size } };
}

// ---- ヘッダの値と、できるバイトの並び ----

describe('LRX を作る（6.3 のヘッダの値の決め方。2 章の形）', () => {
  it('確かめた SDCC の出力と同じ形の入力から、ヘッダとイメージを作る', () => {
    const result = buildLrx(input());
    expect(result.errors).toEqual([]);
    expect(result.header).toEqual({ load: 0x0100, entry: 0x0100, imageSize: 40, bssSize: 43, stackSize: 1024 });
    const bytes = result.bytes ?? new Uint8Array();
    expect(bytes.length).toBe(32 + 40);
    expect([...bytes.subarray(0, 18)]).toEqual([
      0x4c, 0x52, 0x58, 0x1a, 1, 1, 1, 0, 0x00, 0x01, 0x00, 0x01, 40, 0, 43, 0, 0x00, 0x04,
    ]);
    expect([...bytes.subarray(18, 32)]).toEqual(new Array<number>(14).fill(0));
    expect([...bytes.subarray(32)]).toEqual(Array.from({ length: 40 }, (_, i) => imageByte(i)));
  });

  it('イメージは、Z80-Lens のローダーが読んだ番地と中身と同じ', () => {
    for (const [areas, chunk] of [
      [layout(), 32],
      [layout({ code: 300, initializer: 0, data: 5 }), 16],
      [layout({ code: 1, initializer: 0, data: 0 }), 255],
    ] as const) {
      const value = { ...input(areas), ihx: makeIhx(0x0100, (areas._DATA?.start ?? 0) - 0x0100, chunk) };
      const result = buildLrx(value);
      expect(result.errors).toEqual([]);
      const lens = parseIntelHex(value.ihx);
      expect(lens.ok).toBe(true);
      if (lens.ok) {
        expect(lens.program.segments.length).toBe(1);
        expect(lens.program.segments[0]?.address).toBe(0x0100);
        expect([...(lens.program.segments[0]?.bytes ?? [])]).toEqual([...(result.bytes ?? new Uint8Array()).subarray(32)]);
      }
    }
  });

  it('BSS は、変数の領域の終わりのうち、いちばん大きいもの − s__DATA（すき間は BSS に入る）', () => {
    // _BSS を、_INITIALIZED の後ろに 4 バイト空けて置く
    const base = layout({ bss: 6 });
    const areas = moved('_BSS', (base._BSS?.start ?? 0) + 4, 6, base);
    expect(buildLrx(input(areas)).header?.bssSize).toBe(41 + 2 + 4 + 6);
    // 長さ 0 の領域は、番地が大きくても BSS を伸ばさない（終わり = 始まり）
    expect(buildLrx(input(moved('_HEAP', 0x0200, 0))).header?.bssSize).toBe(0x0200 - 0x0128);
  });

  it('変数が無ければ BSS は 0。初期値つきの変数が無ければ、長さ 0 の _INITIALIZER は s__DATA にあってよい', () => {
    const areas = layout({ initializer: 0, data: 0 });
    expect(areas._INITIALIZER).toEqual({ start: 0x0126, size: 0 });
    expect(areas._DATA?.start).toBe(0x0126);
    const result = buildLrx(input(areas));
    expect(result.errors).toEqual([]);
    expect(result.header).toEqual({ load: 0x0100, entry: 0x0100, imageSize: 38, bssSize: 0, stackSize: 1024 });
  });

  it('同じ入力からは、いつも同じバイトの並びができる（記録の順と、記号の順は結果を変えない）', () => {
    const value = input(layout({ code: 200 }));
    const first = buildLrx(value).bytes;
    expect(buildLrx(value).bytes).toEqual(first);
    const lines = value.ihx.trim().split('\n');
    const shuffled = [...lines.slice(0, -1).reverse(), lines[lines.length - 1]].join('\r\n');
    const noi = value.noi.trim().split('\n').reverse().join('\n');
    expect(buildLrx({ ihx: shuffled, noi }).bytes).toEqual(first);
  });

  it('値は include/lrexos/lrx.h と同じ', () => {
    const header = readFileSync(new URL('../../include/lrexos/lrx.h', import.meta.url), 'utf8');
    const defines = new Map<string, number>();
    for (const match of header.matchAll(/^#define\s+(LRX_\w+)\s+(0x[0-9A-Fa-f]+|\d+)u/gm)) {
      if (match[1] !== undefined && match[2] !== undefined) {
        defines.set(match[1], Number(match[2]));
      }
    }
    expect(Object.fromEntries(defines)).toEqual({
      LRX_HEADER_SIZE: LRX.headerSize,
      LRX_OFF_MAGIC: LRX.offsets.magic,
      LRX_OFF_FORMAT: LRX.offsets.format,
      LRX_OFF_ARCH: LRX.offsets.arch,
      LRX_OFF_ABI: LRX.offsets.abi,
      LRX_OFF_RESERVED0: LRX.offsets.reserved0,
      LRX_OFF_LOAD: LRX.offsets.load,
      LRX_OFF_ENTRY: LRX.offsets.entry,
      LRX_OFF_IMAGE_SIZE: LRX.offsets.imageSize,
      LRX_OFF_BSS_SIZE: LRX.offsets.bssSize,
      LRX_OFF_STACK_SIZE: LRX.offsets.stackSize,
      LRX_OFF_RESERVED: LRX.offsets.reserved,
      LRX_MAGIC_0: LRX.magic[0],
      LRX_MAGIC_1: LRX.magic[1],
      LRX_MAGIC_2: LRX.magic[2],
      LRX_MAGIC_3: LRX.magic[3],
      LRX_FORMAT: LRX.format,
      LRX_ARCH_Z80: LRX.archZ80,
      LRX_ABI: LRX.abi,
      LRX_LOAD: LRX.load,
      LRX_LIMIT: LRX.limit,
      LRX_STACK_MIN: LRX.stackMin,
      LRX_STACK_DEFAULT: LRX.stackDefault,
    });
  });
});

// ---- 検査（6.3 の表の 1 行ずつ）----

describe('検査（6.3 の表。EF-08）', () => {
  it('記号: 入口と、各領域の s__・l__ のどれが無くても誤り', () => {
    const names = ['_start'];
    for (const area of [...IMAGE_AREAS, ...BSS_AREAS, ...FIXED_AREAS]) {
      names.push(`s_${area}`, `l_${area}`);
    }
    expect(names.length).toBe(1 + 24);
    const good = input();
    for (const name of names) {
      const noi = good.noi
        .split('\n')
        .filter((line) => !line.startsWith(`DEF ${name} `))
        .join('\n');
      expect(errors({ ...good, noi }), name).toEqual([`symbol: ${name} is missing`]);
    }
    // 名前の一部が同じ記号（s__CODE と s__CODEX）は、別の記号
    const noi = good.noi.replace('DEF s__CODE 0x100', 'DEF s__CODEX 0x100');
    expect(errors({ ...good, noi })).toEqual(['symbol: s__CODE is missing']);
  });

  it('記号の一覧: DEF の行の形の誤りと、同じ記号の 2 つの値。DEF でない行は読まない。改行は CR LF・CR でもよい', () => {
    const list: string[] = [];
    const symbols = parseNoi('DEF a 0x10\r\nDEF b 0X20\rDEF c 0x\nDEF  d   0xFf  \nLOAD x.ihx\nDEFINE e 0x1\nDEF a 0x10\nDEF a 0x11\n', list);
    expect(list).toEqual(['noi: line 2: not a symbol definition', 'noi: line 3: not a symbol definition', 'noi: a has two values (0x0010 and 0x0011)']);
    expect([...symbols]).toEqual([
      ['a', 0x11],
      ['d', 0xff],
    ]);
    // 形の誤りは、LRX を作らない
    const good = input();
    expect(buildLrx({ ...good, noi: `${good.noi}DEF broken\n` }).bytes).toBeUndefined();
  });

  it('記号の値が 16 ビットを超えたら、イメージの場所を取る前に誤りにする（例外を投げない。Codex のレビュー L2-m01）', () => {
    const good = input();
    const list: string[] = [];
    expect([...parseNoi('DEF a 0xFFFF\nDEF b 0x10000\n', list)]).toEqual([['a', 0xffff]]);
    expect(list).toEqual(['noi: b is not a 16-bit value (0x10000)']);
    for (const value of ['10000', '10000000000000000']) {
      const noi = good.noi.replace(/^DEF s__DATA 0x[0-9A-Fa-f]+$/m, `DEF s__DATA 0x${value}`);
      expect(noi).not.toBe(good.noi);
      const result = buildLrx({ ...good, noi });
      expect(result.bytes).toBeUndefined();
      // 断った記号は、無い記号として扱う
      expect(result.errors).toEqual([`noi: s__DATA is not a 16-bit value (0x${value})`, 'symbol: s__DATA is missing']);
    }
  });

  it('Intel HEX の誤り（チェックサム、終わりの記録が無い）は、検査の誤りになる', () => {
    const good = input();
    const bad = good.ihx.replace(/^(:.{8})(.)/, (_, head: string, digit: string) => `${head}${digit === '0' ? '1' : '0'}`);
    expect(errors({ ...good, ihx: bad })).toContain('ihx: line 1: bad checksum');
    expect(errors({ ...good, ihx: good.ihx.replace(':00000001FF\n', '') })).toEqual(['ihx: the end-of-file record is missing']);
  });

  it('読み込む番地: s__CODE が 0x0100 でない（OS の順 12 と同じ条件。文は 1 つ）', () => {
    const shifted: Layout = {};
    for (const [name, area] of Object.entries(layout())) {
      shifted[name] = name === '_CABS' || name === '_DABS' ? area : { start: area.start + 0x100, size: area.size };
    }
    expect(errors(input(shifted))).toEqual(['load: s__CODE is 0x0200, not 0x0100']);
    const low: Layout = {};
    for (const [name, area] of Object.entries(layout())) {
      low[name] = name === '_CABS' || name === '_DABS' ? area : { start: area.start - 1, size: area.size };
    }
    expect(errors(input(low))).toEqual(['load: s__CODE is 0x00FF, not 0x0100']);
  });

  it('入口の位置: _start が _CODE の先頭でない（イメージの中でも誤り。8 章）', () => {
    const good = input();
    // 0x0103 は _main（ほかの関数、例えば _lrx_syscall と同じく _CODE の中）、0x0126 は s__INITIALIZER の番地
    for (const start of [0x0101, 0x0103, 0x0125, 0x0126]) {
      expect(errors({ ...good, noi: makeNoi(layout(), start) })).toEqual([
        `entry: _start (0x${start.toString(16).toUpperCase().padStart(4, '0')}) is not at the start of _CODE (0x0100)`,
      ]);
    }
    // イメージの外: OS の順 14 にも当たる
    expect(errors({ ...good, noi: makeNoi(layout(), 0x00ff) })).toEqual([
      'entry: _start (0x00FF) is not at the start of _CODE (0x0100)',
      'entry: _start (0x00FF) is not in the image (0x0100-0x0128)',
    ]);
    expect(errors({ ...good, noi: makeNoi(layout(), 0x0128) })).toEqual([
      'entry: _start (0x0128) is not at the start of _CODE (0x0100)',
      'entry: _start (0x0128) is not in the image (0x0100-0x0128)',
    ]);
  });

  it('入口の位置: _CODE が空（l__CODE が 0）', () => {
    // 初期値だけのイメージ（入口は、イメージの中にある）
    expect(errors(input(layout({ code: 0 })))).toEqual(['entry: _CODE is empty']);
    // イメージも空: OS の順 14 にも当たる
    expect(errors(input(layout({ code: 0, initializer: 0 })))).toEqual([
      'entry: _CODE is empty',
      'entry: _start (0x0100) is not in the image (0x0100-0x0100)',
    ]);
  });

  it('並び: コードの側の領域が load 以上 s__DATA 以下に無い', () => {
    // _HOME（長さ 0）が s__DATA の後ろ
    expect(errors(input(moved('_HOME', 0x0129, 0)))).toEqual([
      'order: _HOME (0x0129-0x0129) is not between load (0x0100) and s__DATA (0x0128)',
    ]);
    // 長さ 0 の領域は、s__DATA（範囲の終わり）にあってよい
    expect(errors(input(moved('_GSFINAL', 0x0128, 0)))).toEqual([]);
    // 始まりは範囲の中で、終わりが s__DATA を超える（_INITIALIZER と _DATA にも重なる）
    expect(errors(input(moved('_HOME', 0x0127, 2)))).toEqual([
      'order: _HOME (0x0127-0x0129) is not between load (0x0100) and s__DATA (0x0128)',
      'overlap: _HOME (0x0127-0x0129) and _INITIALIZER (0x0126-0x0128)',
      'overlap: _HOME (0x0127-0x0129) and _DATA (0x0128-0x0151)',
    ]);
    // load より前
    expect(errors(input(moved('_GSINIT', 0x00ff, 0)))).toEqual([
      'order: _GSINIT (0x00FF-0x00FF) is not between load (0x0100) and s__DATA (0x0128)',
    ]);
  });

  it('並び: 変数の側の領域が s__DATA より前にある', () => {
    expect(errors(input(moved('_BSS', 0x0127, 0)))).toEqual(['order: _BSS (0x0127-0x0127) is before s__DATA (0x0128)']);
    expect(errors(input(moved('_HEAP', 0x0128, 0)))).toEqual([]);
  });

  it('重なり: 長さが 0 でない領域の 2 つが重なる', () => {
    expect(errors(input(moved('_HOME', 0x0125, 1)))).toEqual(['overlap: _CODE (0x0100-0x0126) and _HOME (0x0125-0x0126)']);
    // 変数の側（イメージに出ないので、ここだけが見つける）
    expect(errors(input(moved('_INITIALIZED', 0x0150)))).toEqual([
      'overlap: _DATA (0x0128-0x0151) and _INITIALIZED (0x0150-0x0152)',
    ]);
    // 1 バイトだけの重なり（後ろの領域の最後のバイトから、前の領域が始まる場合も）
    expect(errors(input(moved('_BSS', 0x0150, 2)))).toEqual([
      'overlap: _DATA (0x0128-0x0151) and _BSS (0x0150-0x0152)',
      'overlap: _INITIALIZED (0x0151-0x0153) and _BSS (0x0150-0x0152)',
    ]);
    // 隣り合うだけなら重ならない。長さ 0 の領域は、ほかの領域の中にあってもよい
    expect(errors(input(moved('_BSEG', 0x0130, 0)))).toEqual([]);
    expect(errors(input(moved('_HOME', 0x0110, 0)))).toEqual([]);
  });

  it('重なり: _INITIALIZER がイメージの中に無い、_INITIALIZED が BSS の中に無い', () => {
    // _INITIALIZER を BSS の後ろへ（並びの検査にも当たる。初期値の写しの元が、イメージの外になる）
    expect(errors(input(moved('_INITIALIZER', 0x0160)))).toEqual([
      'order: _INITIALIZER (0x0160-0x0162) is not between load (0x0100) and s__DATA (0x0128)',
      'overlap: _INITIALIZER (0x0160-0x0162) is not in the image (0x0100-0x0128)',
    ]);
    // _INITIALIZED をイメージの中へ（並びの検査と、_CODE との重なりにも当たる）
    expect(errors(input(moved('_INITIALIZED', 0x0110)))).toEqual([
      'order: _INITIALIZED (0x0110-0x0112) is before s__DATA (0x0128)',
      'overlap: _CODE (0x0100-0x0126) and _INITIALIZED (0x0110-0x0112)',
      // BSS の終わりは、長さ 0 の _BSEG・_BSS・_HEAP の番地（0x0153）
      'overlap: _INITIALIZED (0x0110-0x0112) is not in the BSS (0x0128-0x0153)',
    ]);
  });

  it('イメージの連続: すき間・重なり・範囲の外の記録・足りない終わり', () => {
    const good = input();
    const head = record(0x0100, [1, 2, 3, 4]);
    const end = ':00000001FF\n';
    const rest = (from: number): string => record(from, Array.from({ length: 0x0128 - from }, () => 0));
    // すき間
    expect(errors({ ...good, ihx: `${head}\n${rest(0x0105)}\n${end}` })).toEqual(['image: no record for 0x0104-0x0105']);
    // 重なり（同じバイトでも誤り）
    expect(errors({ ...good, ihx: `${head}\n${record(0x0103, [4])}\n${rest(0x0104)}\n${end}` })).toEqual([
      'image: the record at 0x0103 (line 2) overlaps another record',
    ]);
    // 範囲の外（前と後ろ）
    expect(errors({ ...good, ihx: `${record(0x00ff, [9])}\n${rest(0x0100)}\n${end}` })).toEqual([
      'image: the record at 0x00FF (line 1) is outside the image (0x0100-0x0128)',
    ]);
    // 終わりがはみ出す記録は、範囲の外とだけ数える（重なりの文は出さない）
    expect(errors({ ...good, ihx: `${rest(0x0100)}\n${record(0x0127, [9, 9])}\n${end}` })).toEqual([
      'image: the record at 0x0127 (line 2) is outside the image (0x0100-0x0128)',
    ]);
    expect(errors({ ...good, ihx: `${rest(0x0100)}\n${record(0x0128, [9])}\n${end}` })).toEqual([
      'image: the record at 0x0128 (line 2) is outside the image (0x0100-0x0128)',
    ]);
    // 終わりが足りない（最後の 1 バイトだけでも）。記録が 1 つも無い
    expect(errors({ ...good, ihx: `${head}\n${end}` })).toEqual(['image: no record for 0x0104-0x0128']);
    expect(errors({ ...good, ihx: `${record(0x0100, new Array<number>(39).fill(0))}\n${end}` })).toEqual([
      'image: no record for 0x0127-0x0128',
    ]);
    expect(errors({ ...good, ihx: end })).toEqual(['image: no record for 0x0100-0x0128']);
  });

  it('初期値: l__INITIALIZER と l__INITIALIZED が違う', () => {
    expect(errors(input(layout({ initializer: 2, initialized: 3 })))).toEqual([
      'initializer: l__INITIALIZER (2) and l__INITIALIZED (3) differ',
    ]);
    expect(errors(input(layout({ initializer: 0, initialized: 1 })))).toEqual([
      'initializer: l__INITIALIZER (0) and l__INITIALIZED (1) differ',
    ]);
    expect(errors(input(layout({ initializer: 3, initialized: 2 })))).toEqual([
      'initializer: l__INITIALIZER (3) and l__INITIALIZED (2) differ',
    ]);
  });

  it('実行されないコード: _GSINIT か _GSFINAL が空でない', () => {
    expect(errors(input(layout({ gsinit: 3 })))).toEqual(['gsinit: _GSINIT is not empty (3 B); crt0 does not run it']);
    expect(errors(input(layout({ gsfinal: 1 })))).toEqual(['gsinit: _GSFINAL is not empty (1 B); crt0 does not run it']);
  });

  it('番地が決まった領域: _CABS か _DABS が空でない', () => {
    expect(errors(input({ ...layout(), _CABS: { start: 0x8000, size: 2 } }))).toEqual([
      'absolute: _CABS is not empty (2 B); it is not in the LRX',
    ]);
    expect(errors(input({ ...layout(), _DABS: { start: 0x8000, size: 1 } }))).toEqual([
      'absolute: _DABS is not empty (1 B); it is not in the LRX',
    ]);
  });

  it('OS の検査: スタックの下限（64）', () => {
    expect(errors(input(layout(), 63))).toEqual(['stack: 63 B is less than 64 B']);
    expect(errors(input(layout(), 0))).toEqual(['stack: 0 B is less than 64 B']);
    expect(buildLrx(input(layout(), 64)).header?.stackSize).toBe(64);
  });

  it('OS の検査: load + image + bss + stack が 0x9F00 以下（ちょうどは通る）', () => {
    const room = 0x9f00 - 0x0100 - 40 - 43;
    expect(buildLrx(input(layout(), room)).header?.stackSize).toBe(room);
    expect(errors(input(layout(), room + 1))).toEqual(['size: load + image + bss + stack is 0x9F01, more than 0x9F00']);
    // いちばん大きいイメージ（BSS 0、スタック 64）: 40,384 バイト
    const big = layout({ code: 0x9f00 - 0x0100 - 64, initializer: 0, data: 0 });
    const result = buildLrx(input(big, 64));
    expect(result.errors).toEqual([]);
    expect(result.header?.imageSize).toBe(40384);
    expect(result.bytes?.length).toBe(32 + 40384);
    expect(errors(input(layout({ code: 0x9f00 - 0x0100 - 64, initializer: 0, data: 1 }), 64))).toEqual([
      'size: load + image + bss + stack is 0x9F01, more than 0x9F00',
    ]);
    // 16 ビットを超える和（記号はどれも 16 ビットに収まる。BSS 0xF002 ＋ スタック 0xFFFF）
    expect(errors(input(layout({ data: 0xf000 }), 0xffff))).toEqual(['size: load + image + bss + stack is 0x1F129, more than 0x9F00']);
  });

  it('複数の誤りは、すべて出す（LRX は作らない）', () => {
    const result = buildLrx(input(layout({ gsinit: 1, initialized: 3 }), 10));
    expect(result.errors).toEqual([
      'initializer: l__INITIALIZER (2) and l__INITIALIZED (3) differ',
      'gsinit: _GSINIT is not empty (1 B); crt0 does not run it',
      'stack: 10 B is less than 64 B',
    ]);
    expect(result.header).toBeUndefined();
    expect(result.bytes).toBeUndefined();
  });
});

describe('OS の条件（4 章の順 12・14・15・16）', () => {
  const header = { load: 0x0100, entry: 0x0100, imageSize: 16, bssSize: 0, stackSize: 64 };
  it.each([
    ['正しい', header, []],
    ['load が違う', { ...header, load: 0x0101, entry: 0x0101 }, ['load: s__CODE is 0x0101, not 0x0100']],
    ['入口がイメージの最後のバイト', { ...header, entry: 0x010f }, []],
    ['入口がイメージの次', { ...header, entry: 0x0110 }, ['entry: _start (0x0110) is not in the image (0x0100-0x0110)']],
    ['入口が load より前', { ...header, entry: 0x00ff }, ['entry: _start (0x00FF) is not in the image (0x0100-0x0110)']],
    ['イメージが 0', { ...header, imageSize: 0 }, ['entry: _start (0x0100) is not in the image (0x0100-0x0100)']],
    ['スタックが 63', { ...header, stackSize: 63 }, ['stack: 63 B is less than 64 B']],
    ['ちょうど 0x9F00', { ...header, imageSize: 0x9f00 - 0x0100 - 64 }, []],
    ['0x9F00 を 1 超える', { ...header, bssSize: 0x9f00 - 0x0100 - 64 - 16 + 1 }, ['size: load + image + bss + stack is 0x9F01, more than 0x9F00']],
  ] as const)('%s', (_, value, expected) => {
    expect(checkHeader(value)).toEqual(expected);
  });
});

// ---- コマンドとして動かす（EF-13）----

describe('コマンドとして動かす（node tools/lrx-builder.ts。EF-13）', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  mkdirSync(`${root}build`, { recursive: true });
  const work = `${mkdtempSync(`${root}build/test-lrx-builder-`)}/`;
  const tool = (args: readonly string[]) => spawnSync(process.execPath, ['tools/lrx-builder.ts', ...args], { cwd: root, encoding: 'utf8' });

  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
  });

  function files(value: LrxInput): [string, string] {
    writeFileSync(`${work}app.ihx`, value.ihx);
    writeFileSync(`${work}app.noi`, value.noi);
    return [`${work}app.ihx`, `${work}app.noi`];
  }

  it('作れたら 0 で終わり、ヘッダの値を 1 行で出す。スタックの既定は 1,024', () => {
    const run = tool([...files(input()), `${work}app.lrx`]);
    expect(run.status).toBe(0);
    expect(run.stdout).toBe(`${work}app.lrx: load 0x0100 entry 0x0100 image 40 B bss 43 B stack 1024 B\n`);
    expect(run.stderr).toBe('');
    expect(new Uint8Array(readFileSync(`${work}app.lrx`))).toEqual(buildLrx(input()).bytes);
    const small = tool([...files(input()), `${work}app.lrx`, '64']);
    expect(small.status).toBe(0);
    expect(small.stdout).toContain('stack 64 B');
    expect(tool([...files(input()), `${work}app.lrx`, '00128']).stdout).toContain('stack 128 B');
  });

  it('検査に失敗したら 1 で終わり、誤りを出し、前の .lrx を消す', () => {
    writeFileSync(`${work}old.lrx`, 'old');
    const run = tool([...files(input(layout({ gsinit: 1 }))), `${work}old.lrx`]);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe('lrx-builder: gsinit: _GSINIT is not empty (1 B); crt0 does not run it\n');
    expect(existsSync(`${work}old.lrx`)).toBe(false);
    // スタックが 64 より小さいのは、検査の誤り
    writeFileSync(`${work}old.lrx`, 'old');
    expect(tool([...files(input()), `${work}old.lrx`, '63']).status).toBe(1);
    expect(existsSync(`${work}old.lrx`)).toBe(false);
  });

  it('使い方の誤りは 2 で終わり、前の .lrx を消す（スタックは 10 進の 0〜65,535）', () => {
    for (const stack of ['65536', '-1', '1e3', '0x40', '', ' 64', '64 ', '100000']) {
      writeFileSync(`${work}old.lrx`, 'old');
      const run = tool([...files(input()), `${work}old.lrx`, stack]);
      expect(run.status, stack).toBe(2);
      expect(run.stderr).toBe(`lrx-builder: the stack size must be a decimal number from 0 to 65535: ${stack}\n`);
      expect(existsSync(`${work}old.lrx`)).toBe(false);
    }
    // 65,535 は使い方としては正しい（収まらないので、検査の誤り）
    expect(tool([...files(input()), `${work}old.lrx`, '65535']).status).toBe(1);
    // 先頭の 0 の数は問わない（値で決める。Codex のレビュー L2-m02）
    expect(tool([...files(input()), `${work}old.lrx`, '000064']).status).toBe(0);
    expect(tool([...files(input()), `${work}old.lrx`, '000063']).status).toBe(1);
    expect(tool([...files(input()), `${work}old.lrx`, '0000000000065536']).status).toBe(2);
    // 引数の数
    expect(tool([]).status).toBe(2);
    expect(tool([`${work}app.ihx`, `${work}app.noi`]).status).toBe(2);
    writeFileSync(`${work}old.lrx`, 'old');
    expect(tool([...files(input()), `${work}old.lrx`, '64', 'extra']).status).toBe(2);
    expect(existsSync(`${work}old.lrx`)).toBe(false);
  });

  it('入力のファイルが無ければ 2 で終わり、前の .lrx を消す', () => {
    writeFileSync(`${work}old.lrx`, 'old');
    const run = tool([`${work}none.ihx`, `${work}none.noi`, `${work}old.lrx`]);
    expect(run.status).toBe(2);
    expect(run.stderr).toMatch(/^lrx-builder: .*none\.ihx/);
    expect(existsSync(`${work}old.lrx`)).toBe(false);
  });
});
