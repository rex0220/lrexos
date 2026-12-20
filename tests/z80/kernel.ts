// カーネルのファイルの API（k_*）とパスの解決を、テストから直接呼ぶための道具（docs/syscall.md の 9 章、
// docs/architecture.md の 6.1）。引数の置き場所は docs/abi-z80.md の 2.2（__sdcccall(1)）。
import { BUF, GUARD, PATH_1, RECORD, le16 } from './bios';
import type { LrexMachine } from './machine';

/** 種類（docs/syscall.md の 2.2）。 */
export const LRX_TYPE = { FILE: 1, DIR: 2, DEV: 3 } as const;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface KStat {
  readonly value: number;
  /** lrx_stat_t のバイト（種類 1 B と大きさ 4 B）。 */
  readonly bytes: number[];
}

export interface KDirent {
  readonly value: number;
  /** lrx_dirent_t のバイト（種類 1 B、大きさ 4 B、名前 64 B）。 */
  readonly bytes: number[];
  /** 名前（NUL の手前まで。UTF-8 として読む）。 */
  readonly name: string;
}

export interface KWrite {
  readonly value: number;
  /** コンソールへ出た文字（tty に書いたとき）。 */
  readonly output: string;
}

/** OS のイメージの k_* と path_resolve を呼ぶ。 */
export class Kernel {
  constructor(readonly machine: LrexMachine) {}

  /** NUL で終わるパスを PATH_1 に置く。文字列は UTF-8 にする。 */
  putPath(path: string | Uint8Array): void {
    const bytes = typeof path === 'string' ? encoder.encode(path) : path;
    this.machine.poke(PATH_1, [...bytes, 0]);
  }

  /** NUL で終わる文字列を読む。 */
  string(address: number, max = 128): string {
    const bytes = this.machine.peek(address, max);
    const end = bytes.indexOf(0);
    return decoder.decode(Uint8Array.from(end < 0 ? bytes : bytes.slice(0, end)));
  }

  /** カレントディレクトリ（path_cwd）を置き換える（cd は Phase 2 Step 4）。 */
  setCwd(path: string): void {
    this.machine.poke(this.machine.symbol('_path_cwd'), [...encoder.encode(path), 0]);
  }

  cwd(): string {
    return this.string(this.machine.symbol('_path_cwd'));
  }

  /** path_resolve(path HL)。結果の文字列は path_buf。 */
  resolve(path: string | Uint8Array): { value: number; path: string } {
    this.putPath(path);
    const value = this.machine.call('_path_resolve', { hl: PATH_1 }).value;
    return { value, path: this.string(this.machine.symbol('_path_buf')) };
  }

  /** k_open(path HL, flags DE)。 */
  open(path: string | Uint8Array, flags: number): number {
    this.putPath(path);
    return this.machine.call('_k_open', { hl: PATH_1, de: flags }).value;
  }

  close(fd: number): number {
    return this.machine.call('_k_close', { hl: fd }).value;
  }

  /** k_read(fd HL, buf DE, len スタック 2 B)。tty から読むときは、console を指定する（エコーが出る）。 */
  read(fd: number, length: number, buf = BUF, console = false): number {
    return this.machine.call('_k_read', { hl: fd, de: buf, stack: [le16(length)] }, { console }).value;
  }

  /** k_write(fd HL, buf DE, len スタック 2 B)。書くバイトは、先に buf に置いておく。 */
  write(fd: number, length: number, buf = BUF): KWrite {
    const result = this.machine.call('_k_write', { hl: fd, de: buf, stack: [le16(length)] }, { console: true });
    return { value: result.value, output: result.output };
  }

  /** k_stat(path HL, st DE)。st は、先に GUARD で埋めておく。 */
  stat(path: string | Uint8Array): KStat {
    this.putPath(path);
    this.machine.poke(RECORD, new Array<number>(5 + 4).fill(GUARD));
    const value = this.machine.call('_k_stat', { hl: PATH_1, de: RECORD }).value;
    return { value, bytes: this.machine.peek(RECORD, 5) };
  }

  unlink(path: string | Uint8Array): number {
    this.putPath(path);
    return this.machine.call('_k_unlink', { hl: PATH_1 }).value;
  }

  mkdir(path: string | Uint8Array): number {
    this.putPath(path);
    return this.machine.call('_k_mkdir', { hl: PATH_1 }).value;
  }

  opendir(path: string | Uint8Array): number {
    this.putPath(path);
    return this.machine.call('_k_opendir', { hl: PATH_1 }).value;
  }

  /** k_readdir(fd HL, ent DE)。ent（69 B）と、その後ろの 4 バイトを、先に GUARD で埋めておく。 */
  readdir(fd: number): KDirent {
    this.machine.poke(RECORD, new Array<number>(69 + 4).fill(GUARD));
    const value = this.machine.call('_k_readdir', { hl: fd, de: RECORD }).value;
    const bytes = this.machine.peek(RECORD, 69);
    const nameBytes = bytes.slice(5);
    const end = nameBytes.indexOf(0);
    return { value, bytes, name: decoder.decode(Uint8Array.from(end < 0 ? nameBytes : nameBytes.slice(0, end))) };
  }

  closedir(fd: number): number {
    return this.machine.call('_k_closedir', { hl: fd }).value;
  }
}
