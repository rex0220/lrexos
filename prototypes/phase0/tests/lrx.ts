// 試作 1b: SDCC の Intel HEX と記号の一覧から、LRX のファイル（ヘッダ 32 バイト + イメージ）を作る。
// ヘッダの並びは src/kproto/program.c の注記（試作の仮のもの。正式は docs/executable-format.md）。

import { loadIhx, readNoi } from './harness';

export const LRX_HEADER_SIZE = 32;

function symbol(symbols: ReadonlyMap<string, number>, name: string): number {
  const value = symbols.get(name);
  if (value === undefined) {
    throw new Error(`${name} is not in the symbol list`);
  }
  return value;
}

export function buildLrx(name: string, stackSize = 1024): number[] {
  const image = loadIhx(`${name}.ihx`);
  const symbols = readNoi(`${name}.noi`);
  const load = symbol(symbols, 's__CODE');
  const imageEnd = symbol(symbols, 's__DATA'); // コード・定数・初期値の後ろ（変数はコードのすぐ後ろ）
  const bss = symbol(symbols, 'l__DATA');
  const entry = symbol(symbols, '_start');
  const bytes = new Array<number>(imageEnd - load).fill(0);
  for (const segment of image.segments) {
    for (let index = 0; index < segment.bytes.length; index++) {
      const address = segment.address + index;
      if (address < load || address >= imageEnd) {
        throw new Error(`${name}: byte at 0x${address.toString(16)} is outside the image`);
      }
      bytes[address - load] = segment.bytes[index] ?? 0;
    }
  }
  const word = (value: number): number[] => [value & 0xFF, (value >> 8) & 0xFF];
  const header = [
    0x4C, 0x52, 0x58, 0x1A, // "LRX" 0x1A
    1, 1, 1, 0, // 形式の版・CPU（Z80）・ABI の版・予約
    ...word(load),
    ...word(entry),
    ...word(bytes.length),
    ...word(bss),
    ...word(stackSize),
    ...new Array<number>(14).fill(0),
  ];
  if (header.length !== LRX_HEADER_SIZE) {
    throw new Error('LRX header must be 32 bytes');
  }
  return [...header, ...bytes];
}
