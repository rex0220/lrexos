// Phase 0 の試作 1b: 木の形を持つ、HostFS の仮のデバイス（src/kproto/bios_fs.c のポートとコマンドに合わせる）。
//
// パスや書く中身は、コマンドの前に DATA へ書いておく（LENGTH バイト）。結果の記録（STAT・READDIR）と
// READ の中身は、コマンドの後に DATA から読む（実際の長さは LENGTH）。誤りは STATUS の bit0 と ERROR。
// 本物の HostFS（Z80-Lens）の仕様は docs/hostfs-protocol.md で決める。これは手順の確かめ用。

import type { IODevice } from '@z80-lens/core';

const CMD = { OPEN: 0x02, CLOSE: 0x03, READ: 0x05, WRITE: 0x06, STAT: 0x08, UNLINK: 0x09, MKDIR: 0x0B, OPENDIR: 0x0D, READDIR: 0x0E, CLOSEDIR: 0x0F } as const;
const MODE = { READ: 0x01, WRITE: 0x02, CREATE: 0x04, TRUNC: 0x08, APPEND: 0x10 } as const;
const ERR = { NOENT: 2, BADF: 9, EXIST: 17, NOTDIR: 20, ISDIR: 21, INVAL: 22, MFILE: 24, NOSYS: 38, NOTEMPTY: 39 } as const;
const MAX_HANDLES = 16;
const CHUNK = 256;

interface FileHandle {
  readonly kind: 'file';
  readonly path: string;
  readonly mode: number;
  position: number;
}
interface DirHandle {
  readonly kind: 'dir';
  readonly entries: readonly string[];
  readonly path: string;
  index: number;
}

class HostFsError extends Error {
  constructor(readonly code: number) {
    super(`HostFS error ${code}`);
  }
}

export class TreeHostFs implements IODevice {
  readonly files = new Map<string, number[]>();
  readonly dirs = new Set<string>(['/']);
  readonly commandLog: string[] = [];
  private readonly handles = new Map<number, FileHandle | DirHandle>();
  private status = 0;
  private error = 0;
  private handle = 0;
  private length = 0;
  private argument = 0;
  private staged: number[] = [];
  private transfer: number[] = [];
  private transferPosition = 0;

  mkdirs(...paths: string[]): this {
    for (const path of paths) {
      this.dirs.add(path);
    }
    return this;
  }

  put(path: string, bytes: ArrayLike<number> | string): this {
    this.files.set(path, typeof bytes === 'string' ? Array.from(bytes, (c) => c.charCodeAt(0)) : Array.from(bytes));
    return this;
  }

  text(path: string): string | undefined {
    const bytes = this.files.get(path);
    return bytes === undefined ? undefined : String.fromCharCode(...bytes);
  }

  read(port: number): number {
    switch (port) {
      case 0x40:
        return this.status;
      case 0x41:
        return this.error;
      case 0x42:
        return this.transfer[this.transferPosition++] ?? 0xFF;
      case 0x43:
        return this.handle;
      case 0x44:
        return this.length & 0xFF;
      case 0x45:
        return this.length >> 8;
      default:
        return 0xFF;
    }
  }

  write(port: number, value: number): void {
    switch (port) {
      case 0x40:
        this.run(value);
        break;
      case 0x42:
        if (this.staged.length < CHUNK) {
          this.staged.push(value);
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
        this.argument = value;
        break;
      default:
        break;
    }
  }

  private run(command: number): void {
    this.status = 0;
    this.error = 0;
    this.transfer = [];
    this.transferPosition = 0;
    try {
      this.execute(command);
    } catch (error) {
      if (!(error instanceof HostFsError)) {
        throw error;
      }
      this.status = 0x01;
      this.error = error.code;
      this.length = 0;
    }
    this.staged = [];
  }

  private stagedPath(): string {
    if (this.staged.length !== this.length || this.length === 0) {
      throw new HostFsError(ERR.INVAL);
    }
    return String.fromCharCode(...this.staged);
  }

  private parentOf(path: string): string {
    const at = path.lastIndexOf('/');
    return at <= 0 ? '/' : path.slice(0, at);
  }

  private execute(command: number): void {
    switch (command) {
      case CMD.OPEN: {
        const path = this.stagedPath();
        const mode = this.argument;
        this.commandLog.push(`OPEN ${path} ${mode}`);
        if (this.dirs.has(path)) {
          throw new HostFsError(ERR.ISDIR);
        }
        if (!this.files.has(path)) {
          if ((mode & MODE.CREATE) === 0) {
            throw new HostFsError(ERR.NOENT);
          }
          if (!this.dirs.has(this.parentOf(path))) {
            throw new HostFsError(ERR.NOENT);
          }
          this.files.set(path, []);
        } else if ((mode & MODE.TRUNC) !== 0) {
          this.files.set(path, []);
        }
        this.handle = this.allocate({ kind: 'file', path, mode, position: 0 });
        return;
      }
      case CMD.CLOSE:
      case CMD.CLOSEDIR:
        this.commandLog.push(`${command === CMD.CLOSE ? 'CLOSE' : 'CLOSEDIR'} ${this.handle}`);
        if (!this.handles.delete(this.handle)) {
          throw new HostFsError(ERR.BADF);
        }
        return;
      case CMD.READ: {
        const handle = this.fileHandle();
        const bytes = this.files.get(handle.path) ?? [];
        const count = Math.min(this.length, CHUNK, Math.max(0, bytes.length - handle.position));
        this.transfer = bytes.slice(handle.position, handle.position + count);
        handle.position += count;
        this.length = count;
        return;
      }
      case CMD.WRITE: {
        const handle = this.fileHandle();
        if (this.staged.length !== this.length) {
          throw new HostFsError(ERR.INVAL);
        }
        const bytes = this.files.get(handle.path) ?? [];
        if ((handle.mode & MODE.APPEND) !== 0) {
          handle.position = bytes.length;
        }
        bytes.splice(handle.position, this.staged.length, ...this.staged);
        this.files.set(handle.path, bytes);
        handle.position += this.staged.length;
        return;
      }
      case CMD.STAT: {
        const path = this.stagedPath();
        this.commandLog.push(`STAT ${path}`);
        if (this.dirs.has(path)) {
          this.transfer = [2, 0, 0, 0, 0];
        } else {
          const bytes = this.files.get(path);
          if (bytes === undefined) {
            throw new HostFsError(ERR.NOENT);
          }
          const size = bytes.length;
          this.transfer = [1, size & 0xFF, (size >> 8) & 0xFF, (size >> 16) & 0xFF, (size >>> 24) & 0xFF];
        }
        this.length = 5;
        return;
      }
      case CMD.UNLINK: {
        const path = this.stagedPath();
        if (this.dirs.has(path)) {
          throw new HostFsError(ERR.ISDIR);
        }
        if (!this.files.delete(path)) {
          throw new HostFsError(ERR.NOENT);
        }
        return;
      }
      case CMD.MKDIR: {
        const path = this.stagedPath();
        if (this.dirs.has(path) || this.files.has(path)) {
          throw new HostFsError(ERR.EXIST);
        }
        if (!this.dirs.has(this.parentOf(path))) {
          throw new HostFsError(ERR.NOENT);
        }
        this.dirs.add(path);
        return;
      }
      case CMD.OPENDIR: {
        const path = this.stagedPath();
        if (!this.dirs.has(path)) {
          throw new HostFsError(this.files.has(path) ? ERR.NOTDIR : ERR.NOENT);
        }
        const prefix = path === '/' ? '/' : `${path}/`;
        const children = [...this.dirs, ...this.files.keys()]
          .filter((entry) => entry !== path && entry.startsWith(prefix) && !entry.slice(prefix.length).includes('/'))
          .sort();
        this.handle = this.allocate({ kind: 'dir', path, entries: children, index: 0 });
        return;
      }
      case CMD.READDIR: {
        const handle = this.handles.get(this.handle);
        if (handle?.kind !== 'dir') {
          throw new HostFsError(ERR.BADF);
        }
        const entry = handle.entries[handle.index];
        if (entry === undefined) {
          this.length = 0;
          return;
        }
        handle.index++;
        const name = entry.slice(entry.lastIndexOf('/') + 1);
        const isDir = this.dirs.has(entry);
        const size = isDir ? 0 : (this.files.get(entry)?.length ?? 0);
        this.transfer = [isDir ? 2 : 1, size & 0xFF, (size >> 8) & 0xFF, (size >> 16) & 0xFF, 0, ...Array.from(name, (c) => c.charCodeAt(0))];
        this.length = this.transfer.length;
        return;
      }
      default:
        throw new HostFsError(ERR.NOSYS);
    }
  }

  private fileHandle(): FileHandle {
    const handle = this.handles.get(this.handle);
    if (handle?.kind !== 'file') {
      throw new HostFsError(ERR.BADF);
    }
    return handle;
  }

  private allocate(handle: FileHandle | DirHandle): number {
    for (let number = 1; number <= MAX_HANDLES; number++) {
      if (!this.handles.has(number)) {
        this.handles.set(number, handle);
        return number;
      }
    }
    throw new HostFsError(ERR.MFILE);
  }

  get openHandles(): number {
    return this.handles.size;
  }
}
