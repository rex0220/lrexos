// tools/check-size.ts のテスト（docs/architecture.md の 2.3 の表。要件 MEM-01、MEM-02、BLD-05）。
// 作ったマップ・記号の一覧・Intel HEX で、表の検査の 1 つずつと、境界の値を確かめる。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SIZE_LIMIT, SIZE_TARGET, checkSize } from '../../tools/check-size.ts';

interface TestArea {
  readonly name: string;
  readonly start: number;
  readonly size: number;
}

interface TestRecord {
  readonly address: number;
  readonly length: number;
}

function hex8(value: number): string {
  return value.toString(16).toUpperCase().padStart(8, '0');
}

/** SDCC のリンカーのマップの形（記号の表と、大きさが 0 でない領域の表の行）。 */
function makeMap(areas: readonly TestArea[]): string {
  const lines = ['ASxxxx Linker V05.50.4-SDLD,  page 1.', 'Hexadecimal  [32-Bits]', ''];
  lines.push('Area                                    Addr        Size        Decimal Bytes (Attributes)');
  lines.push('.  .ABS.                            00000000    00000000 =           0. bytes (ABS,CON)');
  lines.push('     00000000  .__.ABS.                           main');
  for (const area of areas) {
    lines.push(`     ${hex8(area.start)}  s_${area.name}                         `);
    lines.push(`     ${hex8(area.size)}  l_${area.name}                         `);
  }
  for (const area of areas) {
    if (area.size > 0) {
      lines.push('Area                                    Addr        Size        Decimal Bytes (Attributes)');
      lines.push(
        `${area.name.padEnd(36)}${hex8(area.start)}    ${hex8(area.size)} =${String(area.size).padStart(12)}. bytes (REL,CON)`,
      );
      lines.push(`     ${hex8(area.start)}  _some_symbol                       main`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function makeNoi(areas: readonly TestArea[]): string {
  const lines = ['DEF .__.ABS. 0x0'];
  for (const area of areas) {
    lines.push(`DEF s_${area.name} 0x${area.start.toString(16).toUpperCase()}`);
    lines.push(`DEF l_${area.name} 0x${area.size.toString(16).toUpperCase()}`);
  }
  lines.push('DEF _kmain 0xA123', 'LOAD lrexos.ihx');
  return `${lines.join('\n')}\n`;
}

function hexRecord(address: number, type: number, data: readonly number[]): string {
  const bytes = [data.length, (address >> 8) & 0xFF, address & 0xFF, type, ...data];
  const sum = bytes.reduce((total, byte) => total + byte, 0);
  bytes.push(-sum & 0xFF);
  return `:${bytes.map((byte) => byte.toString(16).toUpperCase().padStart(2, '0')).join('')}`;
}

function makeIhx(records: readonly TestRecord[]): string {
  const lines: string[] = [];
  for (const record of records) {
    for (let done = 0; done < record.length; done += 32) {
      const length = Math.min(32, record.length - done);
      lines.push(hexRecord((record.address + done) & 0xFFFF, 0x00, new Array<number>(length).fill(0x00)));
    }
  }
  lines.push(hexRecord(0, 0x01, []));
  return `${lines.join('\n')}\n`;
}

/** 正しい配置の例（今の OS に近い形）。 */
function goodAreas(codeSize = 3000, dataSize = 300): TestArea[] {
  const codeEnd = 0xA000 + codeSize;
  const dataEnd = 0xF000 + dataSize;
  return [
    { name: '_HEADER', start: 0, size: 0 },
    { name: '_HEADER0', start: 0, size: 3 },
    { name: '_HEADER8', start: 0, size: 2 },
    { name: '_CABS', start: 0, size: 0 },
    { name: '_DABS', start: 0, size: 0 },
    { name: '_CODE', start: 0xA000, size: codeSize },
    { name: '_HOME', start: codeEnd, size: 0 },
    { name: '_INITIALIZER', start: codeEnd, size: 0 },
    { name: '_GSINIT', start: codeEnd, size: 0 },
    { name: '_GSFINAL', start: codeEnd, size: 0 },
    { name: '_DATA', start: 0xF000, size: dataSize },
    { name: '_INITIALIZED', start: dataEnd, size: 0 },
    { name: '_BSEG', start: dataEnd, size: 0 },
    { name: '_BSS', start: dataEnd, size: 0 },
    { name: '_HEAP', start: dataEnd, size: 0 },
  ];
}

const GOOD_RECORDS: readonly TestRecord[] = [
  { address: 0x0000, length: 3 },
  { address: 0x0066, length: 2 },
  { address: 0xA000, length: 3000 },
];

function check(areas: readonly TestArea[], records: readonly TestRecord[] = GOOD_RECORDS) {
  return checkSize({ map: makeMap(areas), noi: makeNoi(areas), ihx: makeIhx(records) });
}

/** 領域を 1 つ差し替える（無ければ足す）。 */
function withArea(areas: readonly TestArea[], changed: TestArea): TestArea[] {
  const rest = areas.filter((area) => area.name !== changed.name);
  return [...rest, changed];
}

describe('正しい配置', () => {
  it('誤りも警告も無く、大きさを合計する（コードと定数 ＋ 変数 ＋ スタック 1 KiB。0 ページは除く）', () => {
    const result = check(goodAreas());
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.code).toBe(3000);
    expect(result.data).toBe(300);
    expect(result.stack).toBe(1024);
    expect(result.total).toBe(4324);
    expect(result.report).toContain('result: OK\n');
    expect(result.report).toContain('image: page 0 5 B, code and constants 3000 B');
  });

  it('報告の 1 行目に、版を書く', () => {
    const areas = goodAreas();
    const result = checkSize({ map: makeMap(areas), noi: makeNoi(areas), ihx: makeIhx(GOOD_RECORDS), version: '0.1.0' });
    expect(result.report.split('\n')[0]).toBe('LrexOS 0.1.0 size report');
  });

  it('コードと定数の 5 つの領域と、変数の 5 つの領域を、それぞれ合計する', () => {
    let areas = goodAreas(1000, 100);
    areas = withArea(areas, { name: '_HOME', start: 0xA3E8, size: 10 });
    areas = withArea(areas, { name: '_INITIALIZER', start: 0xA3F2, size: 20 });
    areas = withArea(areas, { name: '_GSINIT', start: 0xA406, size: 30 });
    areas = withArea(areas, { name: '_GSFINAL', start: 0xA424, size: 1 });
    areas = withArea(areas, { name: '_INITIALIZED', start: 0xF064, size: 20 });
    areas = withArea(areas, { name: '_BSEG', start: 0xF078, size: 1 });
    areas = withArea(areas, { name: '_BSS', start: 0xF079, size: 7 });
    areas = withArea(areas, { name: '_HEAP', start: 0xF080, size: 2 });
    const result = check(areas);
    expect(result.errors).toEqual([]);
    expect(result.code).toBe(1061);
    expect(result.data).toBe(130);
  });
});

describe('コードと定数の区間（0xA000 以上 0xF000 未満）', () => {
  it('区間をちょうど使い切るのは通る', () => {
    const result = check(goodAreas(0x5000, 300), [{ address: 0xA000, length: 0x5000 }]);
    expect(result.errors).toEqual([]);
    expect(result.code).toBe(20480);
  });

  it('1 バイトでも超えると失敗する', () => {
    const result = check(goodAreas(0x5001, 0), [{ address: 0xA000, length: 0x5000 }]);
    expect(result.errors.some((error) => error.startsWith('code: area _CODE (0xA000-0xF001)'))).toBe(true);
  });

  it('0xA000 より前から始まると失敗する', () => {
    const result = check(withArea(goodAreas(), { name: '_CODE', start: 0x9FFF, size: 16 }));
    expect(result.errors.some((error) => error.startsWith('code: area _CODE (0x9FFF-0xA00F)'))).toBe(true);
  });

  it('初期値の写しのもと（_INITIALIZER）が変数の区間にあると失敗する', () => {
    const result = check(withArea(goodAreas(), { name: '_INITIALIZER', start: 0xF200, size: 4 }));
    expect(result.errors.some((error) => error.startsWith('code: area _INITIALIZER'))).toBe(true);
  });

  it('大きさが 0 の領域は、区間の終わり（0xF000）にあってもよい', () => {
    const result = check(withArea(goodAreas(), { name: '_GSFINAL', start: 0xF000, size: 0 }));
    expect(result.errors).toEqual([]);
  });
});

describe('変数の区間（0xF000 以上 0xFC00 未満）', () => {
  it('区間をちょうど使い切るのは通る', () => {
    const result = check(goodAreas(3000, 0xC00));
    expect(result.errors).toEqual([]);
    expect(result.data).toBe(3072);
  });

  it('1 バイトでもスタックの領域に入ると失敗する', () => {
    const result = check(goodAreas(3000, 0xC01));
    expect(result.errors.some((error) => error.startsWith('data: area _DATA (0xF000-0xFC01)'))).toBe(true);
  });

  it('コードの区間から始まると失敗する', () => {
    const result = check(withArea(goodAreas(), { name: '_DATA', start: 0xEFFF, size: 8 }));
    expect(result.errors.some((error) => error.startsWith('data: area _DATA (0xEFFF-0xF007)'))).toBe(true);
  });

  it('初期値つきの変数（_INITIALIZED）がコードの区間にあると失敗する', () => {
    const result = check(withArea(goodAreas(), { name: '_INITIALIZED', start: 0xB000, size: 4 }));
    expect(result.errors.some((error) => error.startsWith('data: area _INITIALIZED'))).toBe(true);
  });
});

describe('領域の重なり', () => {
  it('2 つの領域が重なると失敗する', () => {
    const result = check(withArea(goodAreas(256), { name: '_HOME', start: 0xA080, size: 16 }));
    expect(result.errors).toEqual(['overlap: _CODE (0xA000-0xA100) and _HOME (0xA080-0xA090)']);
  });

  it('隣り合うだけなら通る。大きさが 0 の領域は、ほかの領域の中にあっても重ならない', () => {
    let areas = withArea(goodAreas(256), { name: '_HOME', start: 0xA100, size: 16 });
    areas = withArea(areas, { name: '_GSINIT', start: 0xA010, size: 0 });
    expect(check(areas).errors).toEqual([]);
  });
});

describe('予期しない領域', () => {
  it('表に無い名前の領域に中身があると失敗する', () => {
    const result = check([...goodAreas(), { name: '_XDATA', start: 0xF400, size: 4 }]);
    expect(result.errors).toEqual(['area: unexpected area _XDATA (0xF400, 4 B)']);
  });

  it('大きさが 0 なら通る。0 ページの _HEADER* は、中身があっても通る', () => {
    const areas = [
      ...goodAreas(),
      { name: '_XDATA', start: 0xF400, size: 0 },
      { name: '_HEADER3', start: 0, size: 3 },
    ];
    expect(check(areas).errors).toEqual([]);
  });

  it('絶対番地の領域（_CABS・_DABS）に中身があると失敗する', () => {
    const result = check(withArea(goodAreas(), { name: '_DABS', start: 0, size: 2 }));
    expect(result.errors).toEqual(['area: unexpected area _DABS (0x0000, 2 B)']);
  });
});

describe('イメージの記録（0 ページと、コードと定数の区間の中だけ）', () => {
  it('0 ページの終わり（0x00FF）と、コードの区間の両端は通る', () => {
    const result = check(goodAreas(), [
      { address: 0x00FF, length: 1 },
      { address: 0xA000, length: 1 },
      { address: 0xEFFF, length: 1 },
    ]);
    expect(result.errors).toEqual([]);
  });

  it('アプリの領域（0x0100〜）の記録は失敗する', () => {
    const result = check(goodAreas(), [...GOOD_RECORDS, { address: 0x0100, length: 1 }]);
    expect(result.errors.some((error) => error.startsWith('image: record 0x0100-0x0101'))).toBe(true);
  });

  it('0 ページからアプリの領域へまたがる記録は失敗する', () => {
    const result = check(goodAreas(), [...GOOD_RECORDS, { address: 0x00FE, length: 4 }]);
    expect(result.errors.some((error) => error.startsWith('image: record 0x00FE-0x0102'))).toBe(true);
  });

  it('変数の領域とスタックの領域の記録は失敗する（変数は、起動のコードが作る）', () => {
    const result = check(goodAreas(), [
      ...GOOD_RECORDS,
      { address: 0xF000, length: 1 },
      { address: 0xFFFF, length: 1 },
      { address: 0x9FFF, length: 2 },
    ]);
    expect(result.errors.filter((error) => error.startsWith('image: record'))).toHaveLength(3);
  });

  it('記録が 1 つも無いと失敗する', () => {
    expect(check(goodAreas(), []).errors).toEqual(['image: no data record']);
  });
});

describe('OS の大きさ（目標 16 KiB、上限 24 KiB）', () => {
  it('ちょうど 16 KiB は、警告にならない', () => {
    const result = check(goodAreas(12288, 3072), [{ address: 0xA000, length: 12288 }]);
    expect(result.total).toBe(SIZE_TARGET);
    expect(result.warnings).toEqual([]);
    expect(result.errors).toEqual([]);
  });

  it('16 KiB を 1 バイト超えると警告する（失敗にはしない）', () => {
    const result = check(goodAreas(12289, 3072), [{ address: 0xA000, length: 12289 }]);
    expect(result.total).toBe(SIZE_TARGET + 1);
    expect(result.warnings).toEqual(['size: the OS is 16385 B, over the target of 16384 B (16 KiB)']);
    expect(result.errors).toEqual([]);
    expect(result.report).toContain('result: OK (with warnings)\n');
  });

  it('ちょうど 24 KiB（3 つの区間を使い切る）は、失敗にならない', () => {
    const result = check(goodAreas(0x5000, 0xC00), [{ address: 0xA000, length: 0x5000 }]);
    expect(result.total).toBe(SIZE_LIMIT);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toHaveLength(1);
  });

  it('24 KiB を超えると失敗する（区間の誤りも、あわせて出す）', () => {
    const result = check(goodAreas(0x5000, 0xC01), [{ address: 0xA000, length: 0x5000 }]);
    expect(result.total).toBe(SIZE_LIMIT + 1);
    expect(result.errors).toContain('size: the OS is 24577 B, over the limit of 24576 B (24 KiB)');
    expect(result.errors.some((error) => error.startsWith('data: area _DATA'))).toBe(true);
    expect(result.report).toContain('result: FAILED\n');
  });
});

describe('マップと記号の一覧の突き合わせ', () => {
  it('両方にある境界の記号の値が違うと失敗する', () => {
    const areas = goodAreas();
    const noi = makeNoi(withArea(areas, { name: '_DATA', start: 0xF100, size: 300 }));
    const result = checkSize({ map: makeMap(areas), noi, ihx: makeIhx(GOOD_RECORDS) });
    expect(result.errors).toEqual(['noi: s__DATA is 0xF100, but the map says 0xF000']);
  });

  it('記号の一覧に OS の境界の記号が無いと失敗する（別のファイルを渡した）', () => {
    const areas = goodAreas();
    const result = checkSize({ map: makeMap(areas), noi: 'DEF _main 0x100\n', ihx: makeIhx(GOOD_RECORDS) });
    expect(result.errors).toEqual(['noi: s__CODE or l__CODE is not found (is this the symbol list of the OS?)']);
  });

  it('マップに _CODE と _DATA が無いと失敗する（別のファイルを渡した）', () => {
    const result = checkSize({ map: 'not a map\n', noi: makeNoi(goodAreas()), ihx: makeIhx(GOOD_RECORDS) });
    expect(result.errors).toContain('map: _CODE or _DATA is not found (is this a linker map of the OS?)');
  });

  it('マップの領域の表の行と、記号の値が違うと失敗する', () => {
    const areas = goodAreas();
    const map = makeMap(areas).replace(/^_DATA {31}0000F000/m, '_DATA                               0000F010');
    const result = checkSize({ map, noi: makeNoi(areas), ihx: makeIhx(GOOD_RECORDS) });
    expect(result.errors).toEqual(['map: area _DATA: the table says 0xF010+300, the symbols say 0xF000+300']);
  });

  it('始まりか大きさの片方の記号が無いと失敗する', () => {
    const areas = goodAreas();
    const map = makeMap(areas).replace(/^.*l__HOME.*\n/m, '');
    const result = checkSize({ map, noi: makeNoi(areas), ihx: makeIhx(GOOD_RECORDS) });
    expect(result.errors).toEqual(['map: area _HOME has no l__HOME symbol']);
  });
});

describe('Intel HEX の読み取り', () => {
  const areas = goodAreas();
  const run = (ihx: string) => checkSize({ map: makeMap(areas), noi: makeNoi(areas), ihx });

  it('チェックサムの誤りは失敗する', () => {
    const result = run(':03A00000C300A09B\n:00000001FF\n');
    expect(result.errors).toContain('ihx: line 1: bad checksum');
  });

  it('終わりの記録が無いと失敗する', () => {
    const result = run(':03A00000C300A0FA\n');
    expect(result.errors).toEqual(['ihx: the end-of-file record is missing']);
  });

  it('64 KiB を超える番地の記録（拡張の記録）は失敗する', () => {
    const result = run(`${hexRecord(0, 0x04, [0x00, 0x01])}\n:03A00000C300A0FA\n:00000001FF\n`);
    expect(result.errors).toEqual(['ihx: line 1: record type 4 is not expected in a 64 KiB image']);
  });

  it('記録でない行と、長さの合わない記録は失敗する', () => {
    const result = run('hello\n:05A00000C300A0FA\n:03A00000C300A0FA\n:00000001FF\n');
    expect(result.errors).toEqual([
      'ihx: line 1: not an Intel HEX record',
      'ihx: line 2: the record length does not match',
    ]);
  });

  it('改行が CR LF でも読める', () => {
    expect(run(':03A00000C300A0FA\r\n:00000001FF\r\n').errors).toEqual([]);
  });
});

describe('実際のビルド（build/lrexos.*）', () => {
  const build = (name: string) => readFileSync(new URL(`../../build/${name}`, import.meta.url), 'utf8');

  it('今の OS は、検査に通る', () => {
    const result = checkSize({ map: build('lrexos.map'), noi: build('lrexos.noi'), ihx: build('lrexos.ihx') });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    // 記号の一覧の値と合う
    const noi = build('lrexos.noi');
    const symbol = (name: string) => Number.parseInt(new RegExp(`^DEF ${name} 0x([0-9A-F]+)$`, 'm').exec(noi)?.[1] ?? '', 16);
    expect(result.code).toBe(symbol('l__CODE') + symbol('l__HOME') + symbol('l__INITIALIZER') + symbol('l__GSINIT') + symbol('l__GSFINAL'));
    expect(result.data).toBe(symbol('l__DATA') + symbol('l__INITIALIZED') + symbol('l__BSEG') + symbol('l__BSS') + symbol('l__HEAP'));
    expect(symbol('s__CODE')).toBe(0xA000);
    expect(symbol('s__DATA')).toBe(0xF000);
  });

  it('make が作った build/size.txt は、同じ報告になっている', () => {
    const version = readFileSync(new URL('../../VERSION', import.meta.url), 'utf8').trim();
    const result = checkSize({ map: build('lrexos.map'), noi: build('lrexos.noi'), ihx: build('lrexos.ihx'), version });
    expect(build('size.txt')).toBe(result.report);
  });
});

describe('コマンドとして動かす（node tools/check-size.ts）', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const work = fileURLToPath(new URL('../../build/test-check-size/', import.meta.url));
  const tool = (args: readonly string[]) => spawnSync(process.execPath, ['tools/check-size.ts', ...args], { cwd: root, encoding: 'utf8' });

  function files(areas: readonly TestArea[]): string[] {
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    writeFileSync(`${work}os.map`, makeMap(areas));
    writeFileSync(`${work}os.noi`, makeNoi(areas));
    writeFileSync(`${work}os.ihx`, makeIhx(GOOD_RECORDS));
    return [`${work}os.map`, `${work}os.noi`, `${work}os.ihx`, `${work}size.txt`];
  }

  it('合格なら 0 で終わり、報告を画面とファイルに書く', () => {
    const run = tool([...files(goodAreas()), '9.9.9']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('LrexOS 9.9.9 size report');
    expect(readFileSync(`${work}size.txt`, 'utf8')).toBe(run.stdout);
  });

  it('検査に失敗したら 1 で終わる（報告には、誤りの行がある）', () => {
    const run = tool(files(goodAreas(3000, 0xC01)));
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('error: data: area _DATA (0xF000-0xFC01)');
    expect(run.stdout).toContain('result: FAILED');
  });

  it('警告だけなら 0 で終わる', () => {
    const run = tool(files(goodAreas(12289, 3072)));
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('warning: size: the OS is 16385 B');
  });

  it('引数が足りないか、ファイルが無ければ 2 で終わる', () => {
    expect(tool([]).status).toBe(2);
    const run = tool([`${work}none.map`, `${work}none.noi`, `${work}none.ihx`, `${work}none.txt`]);
    expect(run.status).toBe(2);
    expect(existsSync(`${work}none.txt`)).toBe(false);
  });
});
