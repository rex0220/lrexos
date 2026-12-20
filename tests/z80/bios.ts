// BIOS のファイルの関数（bios_fs_*）を、テストから直接呼ぶための道具（docs/bios.md の 9 章、
// docs/architecture.md の 6.1）。
//
// - Bios: OS のイメージの bios_fs_* を、引数の置き場所（docs/abi-z80.md の 2.2）に合わせて呼ぶ。
// - ScriptedHostFs: 答えを決められる、試験用の HostFS（cpm モードのボードに取り付ける）。本物の HostFS が
//   返さない値（範囲の外の長さ・ハンドル・種類、0x80 以上のエラー）と、コマンドの時点のレジスタを確かめる。
import { readFileSync } from 'node:fs';
import type { IODevice } from '@z80-lens/core';
import { HOSTFS_PORTS, LrexMachine } from './machine';

/** LrexOS のエラー番号（include/lrexos/errno.h から読む。値を 2 か所に書かない）。 */
export const E: Readonly<Record<string, number>> = (() => {
  const table: Record<string, number> = {};
  const header = readFileSync(new URL('../../include/lrexos/errno.h', import.meta.url), 'utf8');
  for (const match of header.matchAll(/^#define (E[A-Z]+)\s+(\d+)/gm)) {
    if (match[1] !== undefined && match[2] !== undefined) {
      table[match[1]] = Number(match[2]);
    }
  }
  return table;
})();

/** エラー番号の値（無い名前なら、テストを失敗させる）。 */
export function errno(name: string): number {
  const value = E[name];
  if (value === undefined) {
    throw new Error(`${name} is not in errno.h`);
  }
  return value;
}

/** bios_fs_open の mode（docs/bios.md の 2 章）。 */
export const O = { READ: 0x01, WRITE: 0x02, CREATE: 0x04, TRUNC: 0x08, APPEND: 0x10 } as const;
/** 種類（docs/bios.md の 2 章）。 */
export const TYPE = { FILE: 1, DIR: 2 } as const;

/** 引数を置くアプリの領域の番地（Phase 2 では、ほかに何も置かない）。 */
export const PATH_1 = 0x0200;
export const PATH_2 = 0x0300;
/** bios_stat_t（5 B）と bios_dirent_t（69 B）を置く番地。 */
export const RECORD = 0x0400;
/** read と write のバッファ（32,768 B と、その後ろの見張りのバイトが入る）。 */
export const BUF = 0x1000;
/** 書かれないはずの場所に、先に置いておく値。 */
export const GUARD = 0xEE;

const encoder = new TextEncoder();

/** 決まった並びのバイト（seed ごとに違う）。 */
export function pattern(length: number, seed = 0): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (index * 7 + seed * 13 + (index >> 8)) & 0xFF);
}

export function le16(value: number): number[] {
  return [value & 0xFF, (value >> 8) & 0xFF];
}

function le32(value: number): number[] {
  return [value & 0xFF, (value >>> 8) & 0xFF, (value >>> 16) & 0xFF, (value >>> 24) & 0xFF];
}

export interface StatResult {
  readonly value: number;
  /** bios_stat_t のバイト（種類 1 B と大きさ 4 B）。 */
  readonly bytes: number[];
}

export interface ReaddirResult {
  readonly value: number;
  /** bios_dirent_t のバイト（種類 1 B、大きさ 4 B、名前 64 B）。 */
  readonly bytes: number[];
  /** 名前（NUL の手前まで。UTF-8 として読む）。 */
  readonly name: string;
}

/** OS のイメージの bios_fs_* を呼ぶ（docs/bios.md の 6 章。引数の置き場所は docs/abi-z80.md の 2.2）。 */
export class Bios {
  constructor(readonly machine: LrexMachine) {}

  /** NUL で終わるパスを置く。文字列は UTF-8 にする。 */
  putPath(address: number, path: string | Uint8Array): void {
    const bytes = typeof path === 'string' ? encoder.encode(path) : path;
    this.machine.poke(address, [...bytes, 0]);
  }

  connect(): { value: number; version: number } {
    this.machine.poke(RECORD, [GUARD, GUARD]);
    const value = this.machine.call('_bios_fs_connect', { hl: RECORD }).value;
    const [low = 0, high = 0] = this.machine.peek(RECORD, 2);
    return { value, version: low | (high << 8) };
  }

  /** open(path HL, mode スタック 1 B)。 */
  open(path: string | Uint8Array, mode: number): number {
    this.putPath(PATH_1, path);
    return this.machine.call('_bios_fs_open', { hl: PATH_1, stack: [[mode]] }).value;
  }

  close(handle: number): number {
    return this.machine.call('_bios_fs_close', { a: handle }).value;
  }

  /** read(handle A, buf DE, len スタック 2 B)。 */
  read(handle: number, length: number, buf = BUF): number {
    return this.machine.call('_bios_fs_read', { a: handle, de: buf, stack: [le16(length)] }).value;
  }

  /** write(handle A, buf DE, len スタック 2 B)。書くバイトは、先に buf に置いておく。 */
  write(handle: number, length: number, buf = BUF): number {
    return this.machine.call('_bios_fs_write', { a: handle, de: buf, stack: [le16(length)] }).value;
  }

  /** stat(path HL, st DE)。st は、先に GUARD で埋めておく。 */
  stat(path: string | Uint8Array): StatResult {
    this.putPath(PATH_1, path);
    this.machine.poke(RECORD, new Array<number>(5).fill(GUARD));
    const value = this.machine.call('_bios_fs_stat', { hl: PATH_1, de: RECORD }).value;
    return { value, bytes: this.machine.peek(RECORD, 5) };
  }

  unlink(path: string | Uint8Array): number {
    this.putPath(PATH_1, path);
    return this.machine.call('_bios_fs_unlink', { hl: PATH_1 }).value;
  }

  mkdir(path: string | Uint8Array): number {
    this.putPath(PATH_1, path);
    return this.machine.call('_bios_fs_mkdir', { hl: PATH_1 }).value;
  }

  opendir(path: string | Uint8Array): number {
    this.putPath(PATH_1, path);
    return this.machine.call('_bios_fs_opendir', { hl: PATH_1 }).value;
  }

  /** readdir(handle A, ent DE)。ent（69 B）と、その後ろの 4 バイトを、先に GUARD で埋めておく。 */
  readdir(handle: number): ReaddirResult {
    this.machine.poke(RECORD, new Array<number>(69 + 4).fill(GUARD));
    const value = this.machine.call('_bios_fs_readdir', { a: handle, de: RECORD }).value;
    const bytes = this.machine.peek(RECORD, 69);
    const nameBytes = bytes.slice(5);
    const end = nameBytes.indexOf(0);
    const name = new TextDecoder().decode(Uint8Array.from(end < 0 ? nameBytes : nameBytes.slice(0, end)));
    return { value, bytes, name };
  }

  closedir(handle: number): number {
    return this.machine.call('_bios_fs_closedir', { a: handle }).value;
  }

  /** seek(handle A, offset スタック 4 B。生成されたコードで確かめた置き場所)。 */
  seek(handle: number, offset: number): number {
    return this.machine.call('_bios_fs_seek', { a: handle, stack: [le32(offset)] }).value;
  }

  rename(from: string, to: string): number {
    this.putPath(PATH_1, from);
    this.putPath(PATH_2, to);
    return this.machine.call('_bios_fs_rename', { hl: PATH_1, de: PATH_2 }).value;
  }

  rmdir(path: string): number {
    this.putPath(PATH_1, path);
    return this.machine.call('_bios_fs_rmdir', { hl: PATH_1 }).value;
  }
}

// ---------------------------------------------------------------------------
// 試験用の HostFS
// ---------------------------------------------------------------------------

/** コマンドへの答え。書かなかったレジスタは、値を保つ。 */
export interface Reply {
  /** STATUS（既定は 0x00）。 */
  readonly status?: number;
  /** ERROR（既定は 0x00）。 */
  readonly error?: number;
  readonly handle?: number;
  /** LENGTH（既定は、data があれば、その長さ）。 */
  readonly length?: number;
  /** 出力のバッファ（DATA から読ませるバイト）。 */
  readonly data?: readonly number[];
}

/** コマンドを書いた時点のレジスタと、入力のバッファ。 */
export interface CommandRecord {
  readonly command: number;
  readonly handle: number;
  readonly length: number;
  /** ARGUMENT の 4 バイト（ビット 0〜7 が先）。 */
  readonly argument: readonly number[];
  readonly input: readonly number[];
}

/**
 * 答えを決められる、試験用の HostFS（0x40〜0x4F。docs/hostfs-protocol.md の 2 章のポートとレジスタ）。
 * RESET と GET_VERSION には、本物と同じに答える（版は決められる）。ほかのコマンドには、replies を順に使って
 * 答える（尽きたら、成功だけを返す）。中身のファイルは持たない。
 * 入力の決まりのうち、次の 2 つだけを本物と同じに確かめる（3.1・4.0。docs/bios.md の 9 章）: 257 バイト目からは
 * 捨てて、次のコマンド（RESET を除く）を PROTOCOL にする。GET_VERSION の前に入力が残っていたら PROTOCOL。
 * どちらも replies を使わない。LENGTH と入力のバイト数の一致は確かめない（本物の HostFS とのテストで確かめる）。
 */
export class ScriptedHostFs implements IODevice {
  readonly replies: Reply[] = [];
  /** RESET と GET_VERSION を含む、すべてのコマンド。 */
  readonly commands: CommandRecord[] = [];
  /** ポートを読み書きした回数。 */
  accesses = 0;
  /** DATA から読んだバイトの数（出力のバッファの終わりを越えた分を含む）。 */
  dataReads = 0;

  private status = 0x00;
  private error = 0x00;
  private handle = 0x00;
  private length = 0x0000;
  private readonly argument = [0, 0, 0, 0];
  private input: number[] = [];
  private inputOverflow = false;
  private output: readonly number[] = [];
  private position = 0;

  constructor(private readonly version = 1) {}

  read(port: number): number {
    this.accesses++;
    switch (port & 0xFF) {
      case 0x40:
        return this.status;
      case 0x41:
        return this.error;
      case 0x42: {
        this.dataReads++;
        const value = this.output[this.position];
        this.position++;
        return value ?? 0x00;
      }
      case 0x43:
        return this.handle;
      case 0x44:
        return this.length & 0xFF;
      case 0x45:
        return (this.length >> 8) & 0xFF;
      case 0x46:
      case 0x47:
      case 0x48:
      case 0x49:
        return this.argument[(port & 0xFF) - 0x46] ?? 0;
      default:
        return 0x00;
    }
  }

  write(port: number, value: number): void {
    this.accesses++;
    switch (port & 0xFF) {
      case 0x40:
        this.execute(value);
        break;
      case 0x42:
        if (this.input.length < 256) {
          this.input.push(value);
        } else {
          this.inputOverflow = true;
        }
        break;
      case 0x43:
        this.handle = value;
        break;
      case 0x44:
        this.length = (this.length & 0xFF00) | value;
        break;
      case 0x45:
        this.length = (this.length & 0x00FF) | (value << 8);
        break;
      case 0x46:
      case 0x47:
      case 0x48:
      case 0x49:
        this.argument[(port & 0xFF) - 0x46] = value;
        break;
      default:
        break;
    }
  }

  /** レジスタに、古い値を置いておく（BIOS が書き忘れたら、コマンドの記録に残る）。 */
  poison(): void {
    this.handle = 0xAA;
    this.length = 0xBBBB;
    this.argument.fill(0xCC);
  }

  /** RESET と GET_VERSION を除いたコマンド。 */
  operations(): CommandRecord[] {
    return this.commands.filter((record) => record.command > 0x02);
  }

  private execute(command: number): void {
    this.commands.push({
      command,
      handle: this.handle,
      length: this.length,
      argument: [...this.argument],
      input: this.input,
    });
    const input = this.input;
    const overflow = this.inputOverflow;
    this.input = [];
    this.inputOverflow = false;
    this.output = [];
    this.position = 0;
    if (command !== 0x01 && (overflow || (command === 0x02 && input.length > 0))) {
      // PROTOCOL: LENGTH は 0、出力は空。HANDLE と ARGUMENT は変えない（docs/hostfs-protocol.md の 2.2）
      this.status = 0x01;
      this.error = 0x80;
      this.length = 0;
      return;
    }
    if (command === 0x01) {
      this.status = 0x00;
      this.error = 0x00;
      this.handle = 0x00;
      this.length = 0x0000;
      this.argument.fill(0);
      return;
    }
    if (command === 0x02) {
      this.status = 0x00;
      this.error = 0x00;
      this.argument.splice(0, 4, ...le32(this.version));
      return;
    }
    const reply = this.replies.shift() ?? {};
    this.status = reply.status ?? 0x00;
    this.error = reply.error ?? 0x00;
    if (reply.handle !== undefined) {
      this.handle = reply.handle;
    }
    if (reply.length !== undefined) {
      this.length = reply.length;
    } else if (reply.data !== undefined) {
      this.length = reply.data.length;
    }
    this.output = reply.data ?? [];
  }
}

/** 試験用の HostFS を取り付けた machine（cpm モードのボード）と、その BIOS。 */
export function scripted(version = 1): { machine: LrexMachine; device: ScriptedHostFs; bios: Bios } {
  const device = new ScriptedHostFs(version);
  const machine = new LrexMachine({ devices: [[HOSTFS_PORTS, device]] });
  return { machine, device, bios: new Bios(machine) };
}

/** 本物の HostFS（lrexos モードのボード）の machine と、その BIOS。 */
export function real(): { machine: LrexMachine; bios: Bios } {
  const machine = new LrexMachine();
  return { machine, bios: new Bios(machine) };
}
