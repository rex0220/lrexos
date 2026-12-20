// Z80 の実行テストで使う LRX と、手で組み立てた小さなアプリ（docs/executable-format.md の 2 章。Phase 3 Step 2）。
//
// ヘッダは tools/lrx-builder.ts の encodeLrx で作る（値が include/lrexos/lrx.h と同じことは、
// tests/tools/lrx-builder.test.ts が確かめる）。ヘッダの値は自由に変えられる（OS が断る LRX も作れる）。
// アプリは、crt0 と libc より前なので、asm.ts の命令を並べて作る。
import { LRX, type LrxHeader, encodeLrx } from '../../tools/lrx-builder.ts';
import { SYS, code, ld, ret, store, syscall, sysargs } from './asm';
import { hostFsWith } from './machine';
import type { HostFs } from '@z80-lens/hostfs';

export { LRX };

/** image を load（0x0100）から置く LRX。ヘッダの既定は、入口 0x0100、BSS 0、スタック 64、image_size はイメージの長さ。 */
export function lrx(image: ArrayLike<number>, header: Partial<LrxHeader> = {}): Uint8Array {
  return encodeLrx(
    { load: LRX.load, entry: LRX.load, imageSize: image.length, bssSize: 0, stackSize: LRX.stackMin, ...header },
    Uint8Array.from(image),
  );
}

/** コードを load から置き、data の各組（番地、バイト）をその番地に置いたイメージ（すき間は 0）。 */
export function image(program: readonly number[], data: readonly (readonly [number, readonly number[]])[] = []): number[] {
  const bytes = [...program];
  for (const [address, chunk] of data) {
    const offset = address - LRX.load;
    if (offset < program.length) {
      throw new Error(`data at 0x${address.toString(16)} overlaps the code`);
    }
    chunk.forEach((byte, index) => {
      bytes[offset + index] = byte;
    });
  }
  return Array.from(bytes, (byte) => byte ?? 0);
}

/** アプリが記録を置く番地（イメージと BSS の外。テストが読む）。 */
export const REC = 0x8000;

/** 入口で、argc（HL）・argv（DE）・SP を REC・REC+2・REC+4 に置く命令（11 バイト）。 */
export const recordEntry: readonly number[] = code(store.hl(REC), store.de(REC + 2), store.sp(REC + 4));

/** hello: 入口を記録し、"hi\n" を FD 1 に書き（結果は REC+6）、DE = status で main から戻るアプリ（43 バイト）。 */
export function hello(status = 0): number[] {
  const block = 0x0120;
  const text = 0x0128;
  return image(code(recordEntry, syscall(block, REC + 6), ld.de(status), ret), [
    [block, sysargs(SYS.WRITE, 1, text, 3)],
    [text, [0x68, 0x69, 0x0a]],
  ]);
}

/**
 * システムコールを順に呼び、結果を REC+8 から 2 バイトずつ置いて、DE = 0 で戻るアプリ。blocks は引数のブロック
 * （0x0180 から 8 バイトおき）、data は文字列などの置き場所（0x01C0 から。番地、バイト）。
 */
export function calls(blocks: readonly (readonly number[])[], data: readonly (readonly [number, readonly number[]])[] = []): number[] {
  const BLOCKS = 0x0180;
  if (blocks.length > 8) {
    throw new Error('too many blocks');
  }
  const program = code(...blocks.map((_, index) => syscall(BLOCKS + 8 * index, REC + 8 + 2 * index)), ld.de(0), ret);
  return image(program, [...blocks.map((block, index) => [BLOCKS + 8 * index, block] as const), ...data]);
}

const encoder = new TextEncoder();

/** NUL で終わる文字列のバイト。 */
export function cstring(text: string): number[] {
  return [...encoder.encode(text), 0];
}

/**
 * /dev・/bin・/home・/home/readme.txt（"hi\n"）と、directories（/tmp など）を持つ HostFS に、files を置いたもの
 * （まだボードにつないでいない）。
 */
export function fsWithPrograms(
  files: Readonly<Record<string, ArrayLike<number>>> = {},
  directories: readonly string[] = [],
): HostFs {
  const fs = hostFsWith(
    JSON.stringify({
      format: 'lrexos-fs',
      version: 1,
      entries: [
        { path: '/dev', type: 'dir' },
        { path: '/bin', type: 'dir' },
        { path: '/home', type: 'dir' },
        { path: '/home/readme.txt', type: 'file', content: 'aGkK' },
        ...directories.map((path) => ({ path, type: 'dir' })),
      ],
    }),
  );
  for (const [path, data] of Object.entries(files)) {
    const result = fs.writeFile(path, Uint8Array.from(data));
    if (!result.ok) {
      throw new Error(`cannot put ${path}: ${JSON.stringify(result)}`);
    }
  }
  return fs;
}
