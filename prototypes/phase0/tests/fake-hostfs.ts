// Phase 0 の試作の、HostFS の仮のデバイス（READ / WRITE だけ。レジスタの割り当ては src/hostfs_proto.c の注記）。
//
// 本物（Z80-Lens の src/core/devices/host-fs-device.ts）を作る前に、BIOS の手順と INIR / OTIR の
// 規約を確かめるためのもの。DeviceChange は出さない（HostFS は巻き戻しの対象外という方針のとおり）。

import type { IODevice } from '@z80-lens/core';

export const PORT_COMMAND = 0x40;
export const PORT_ERROR = 0x41;
export const PORT_DATA = 0x42;
export const PORT_HANDLE = 0x43;
export const PORT_LENGTH_LO = 0x44;
export const PORT_LENGTH_HI = 0x45;
export const HOSTFS_PORTS: readonly number[] = Array.from({ length: 16 }, (_, index) => 0x40 + index);

export const CMD_READ = 0x05;
export const CMD_WRITE = 0x06;
export const STATUS_ERROR = 0x01;
/** 試作の誤りの番号。 */
export const ERR_PROTOCOL = 0x47;

const CHUNK = 256;

export interface CommandLog {
  readonly command: number;
  readonly handle: number;
  readonly length: number;
  /** コマンドの後の LENGTH（実際の長さ）。 */
  readonly result: number;
}

export class FakeHostFs implements IODevice {
  /** read / write に届いたポート番号（すべて）。 */
  readonly portsSeen: number[] = [];
  readonly commands: CommandLog[] = [];
  dataReads = 0;
  dataWrites = 0;
  /** 転送のバッファより先を読んだ・256 を越えて書いた、などの規約違反の回数。 */
  protocolViolations = 0;

  /** READ が返すファイルの中身。 */
  source: number[] = [];
  readPosition = 0;
  /** WRITE が受け取った中身。 */
  readonly written: number[] = [];
  /** WRITE で受け取れる残り（容量不足の模擬）。 */
  capacityLeft = Number.POSITIVE_INFINITY;
  /** 誤った振る舞いの模擬。 */
  misbehave: 'none' | 'too-long' | 'error' = 'none';

  private status = 0;
  private error = 0;
  private handle = 0;
  private length = 0;
  private transfer: number[] = [];
  private transferPosition = 0;
  private staged: number[] = [];

  read(port: number): number {
    this.portsSeen.push(port);
    switch (port) {
      case PORT_COMMAND:
        return this.status;
      case PORT_ERROR:
        return this.error;
      case PORT_DATA: {
        this.dataReads++;
        const value = this.transfer[this.transferPosition];
        if (value === undefined) {
          this.protocolViolations++;
          return 0xFF;
        }
        this.transferPosition++;
        return value;
      }
      case PORT_HANDLE:
        return this.handle;
      case PORT_LENGTH_LO:
        return this.length & 0xFF;
      case PORT_LENGTH_HI:
        return this.length >> 8;
      default:
        return 0xFF;
    }
  }

  write(port: number, value: number): void {
    this.portsSeen.push(port);
    switch (port) {
      case PORT_COMMAND:
        this.run(value);
        break;
      case PORT_DATA:
        this.dataWrites++;
        if (this.staged.length >= CHUNK) {
          this.protocolViolations++;
        } else {
          this.staged.push(value);
        }
        break;
      case PORT_HANDLE:
        this.handle = value;
        break;
      case PORT_LENGTH_LO:
        this.length = (this.length & 0xFF00) | value;
        break;
      case PORT_LENGTH_HI:
        this.length = (this.length & 0x00FF) | (value << 8);
        break;
      default:
        break;
    }
  }

  private run(command: number): void {
    const requested = this.length;
    this.status = 0;
    this.error = 0;
    if (this.misbehave === 'error') {
      this.fail(ERR_PROTOCOL);
    } else if (command === CMD_READ) {
      if (requested > CHUNK) {
        this.fail(ERR_PROTOCOL);
      } else {
        let count = Math.min(requested, this.source.length - this.readPosition);
        if (this.misbehave === 'too-long') {
          count = requested + 44;
        }
        this.transfer = this.source.slice(this.readPosition, this.readPosition + count);
        this.transferPosition = 0;
        this.readPosition += count;
        this.length = count;
      }
    } else if (command === CMD_WRITE) {
      if (this.staged.length !== requested) {
        this.fail(ERR_PROTOCOL);
      } else {
        const accepted = Math.min(requested, this.capacityLeft);
        this.written.push(...this.staged.slice(0, accepted));
        this.capacityLeft -= accepted;
        this.length = accepted;
      }
    } else {
      this.fail(ERR_PROTOCOL);
    }
    this.staged = [];
    this.commands.push({ command, handle: this.handle, length: requested, result: this.length });
  }

  private fail(error: number): void {
    this.status = STATUS_ERROR;
    this.error = error;
    this.length = 0;
  }
}

/** 0, 1, 2, … と並ぶ、見分けやすいバイト列（251 で一回り。256 の倍数で同じ並びにならない）。 */
export function pattern(length: number, seed = 0): number[] {
  return Array.from({ length }, (_, index) => (index * 7 + seed) % 251);
}
