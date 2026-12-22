// 外部コマンドの Z80 の実行テストが共に使う道具（tests/z80/commands.test.ts・text-commands.test.ts）。
//
// - 行を打って、出力と終了の値（program_exit に着いた時の HL）を得る（send・runWithStatus）。
// - アプリの libc の関数の入口で止め、呼ばずに負の値を返したことにする（returnNow・failAt。本物の HostFS では
//   起こせないエラーを起こす。docs/architecture.md の 6.1）。引数を集める（recordHl）。Ctrl-C を送る（breakAt）。
// - HostFS の中身を読む（readFile・usedBytes）。すべてのファイルの写しを取る（fileDigests）。容量を使い切る（fillFs）。
// - アプリの関数の中の call の戻り先を探す（callReturn。呼んだ関数の戻り値を、戻った所で読む）。
import { createHash } from 'node:crypto';
import { expect } from 'vitest';
import { Kernel } from './kernel';
import { LrexMachine, lf } from './machine';
import { HOST_FS_MAX_FILE_BYTES, HOST_FS_MAX_TOTAL_BYTES } from '@z80-lens/hostfs';
import type { HostFs } from '@z80-lens/hostfs';
import type { CApp } from './apps';

export function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/**
 * 打つ文字を送って入力待ちまで動かし、出力（改行は LF）と、program_exit に着いた時の HL（終了の値）を返す。
 * limit は、動かす T ステートの上限（大きな入力を読むテストだけが広げる）。
 */
export function send(
  machine: LrexMachine,
  text: string,
  hooks: ReadonlyMap<number, () => void> = new Map(),
  limit?: number,
): { output: string; status: number | undefined } {
  const programExit = machine.symbol('_program_exit');
  let status: number | undefined;
  machine.board.uart.receive(Array.from(text, (c) => c.charCodeAt(0)));
  const output = lf(
    machine.runStopping([programExit, ...hooks.keys()], (pc) => {
      if (pc === programExit) {
        const state = machine.board.cpu.getState();
        status = (((state.H << 8) | state.L) ^ 0x8000) - 0x8000;
      } else {
        hooks.get(pc)?.();
      }
    }, limit).text,
  );
  return { output, status };
}

/** 1 行を打ち、エコーの後の出力と終了の値を返す。 */
export function runWithStatus(
  machine: LrexMachine,
  text: string,
  hooks?: ReadonlyMap<number, () => void>,
  limit?: number,
): { output: string; status: number | undefined } {
  const { output, status } = send(machine, `${text}\r`, hooks, limit);
  expect(output.startsWith(`${text}\n`)).toBe(true);
  return { output: output.slice(text.length + 1), status };
}

/** 3 つ目からの引数を、スタックに置く関数（バイト数）。abi-z80.md 2.2 の約束で、呼ばれた側が取り除く。 */
export const STACK_ARGUMENTS: Readonly<Record<string, number>> = { _read: 2, _write: 2, _lrx_write_all: 2 };

/**
 * 入口で止まった関数 name を呼ばずに、value を返したことにする（DE = value。戻り先へ戻り、スタックの引数も
 * 取り除く。abi-z80.md 2.2 の __sdcccall(1)）。
 */
export function returnNow(machine: LrexMachine, name: string, value: number): void {
  const state = machine.board.cpu.getState();
  const [low = 0, high = 0] = machine.peek(state.SP, 2);
  const sp = (state.SP + 2 + (STACK_ARGUMENTS[name] ?? 0)) & 0xffff;
  machine.board.cpu.setState({ PC: low | (high << 8), SP: sp, D: (value >> 8) & 0xff, E: value & 0xff });
}

/** アプリの関数 name の入口に着いた回を数え、fail の回（1 から数える。0 なら数えるだけ）に、value を返したことにする。 */
export function failAt(machine: LrexMachine, app: { symbol(name: string): number }, name: string, fail: number, value: number) {
  const seen = { count: 0 };
  const hooks = new Map([
    [
      app.symbol(name),
      () => {
        seen.count++;
        if (seen.count === fail) {
          returnNow(machine, name, value);
        }
      },
    ],
  ]);
  return { hooks, seen };
}

/** アプリの関数 name を呼んだときの HL（1 番目の引数）を集める。 */
export function recordHl(machine: LrexMachine, app: { symbol(name: string): number }, name: string) {
  const values: number[] = [];
  const hooks = new Map([
    [
      app.symbol(name),
      () => {
        const state = machine.board.cpu.getState();
        values.push((state.H << 8) | state.L);
      },
    ],
  ]);
  return { hooks, values };
}

/**
 * アプリの関数 caller の中にある、callee を呼ぶ `call`（`CD` と番地）の、戻り先の番地。ちょうど 1 つでなければ失敗にする。
 * caller の終わりは、番地が次に大きい記号とする。イメージは LRX の 32 バイトのヘッダの後で、0x0100 に置かれる。
 */
export function callReturn(app: CApp, caller: string, callee: string): number {
  const start = app.symbol(caller);
  const target = app.symbol(callee);
  const end = Math.min(...[...app.symbols.values()].filter((address) => address > start));
  const found: number[] = [];
  for (let address = start; address + 3 <= end; address++) {
    const at = 32 + address - 0x0100;
    if (app.lrx[at] === 0xcd && ((app.lrx[at + 1] ?? 0) | ((app.lrx[at + 2] ?? 0) << 8)) === target) {
      found.push(address + 3);
    }
  }
  expect(found.length).toBe(1);
  return found[0] ?? 0;
}

/** at の n 回目（1 から）に着いたら、Ctrl-C（UART の Break）を送るフック。 */
export function breakAt(machine: LrexMachine, at: number, n = 1): Map<number, () => void> {
  let seen = 0;
  return new Map([
    [
      at,
      () => {
        seen++;
        if (seen === n) {
          machine.board.uart.sendBreak();
        }
      },
    ],
  ]);
}

/** 待っている OS の FD 1 を閉じて、path を flags で開き直す（空いている最小の番号の 1 に入る）。 */
export function replaceStdout(machine: LrexMachine, path: string, flags: number): void {
  const k = new Kernel(machine);
  expect(k.close(1)).toBe(0);
  expect(k.open(path, flags)).toBe(1);
}

export function readFile(fs: HostFs, path: string): Uint8Array {
  const read = fs.readFile(path);
  if (!read.ok) {
    throw new Error(`cannot read ${path}`);
  }
  return read.value;
}

/** HostFS のファイルの大きさの合計。 */
export function usedBytes(fs: HostFs, path = '/'): number {
  const list = fs.list(path);
  if (!list.ok) {
    throw new Error(`cannot list ${path}`);
  }
  return list.value.reduce((sum, entry) => {
    const child = `${path === '/' ? '' : path}/${entry.name}`;
    return sum + (entry.kind === 'directory' ? usedBytes(fs, child) : entry.size);
  }, 0);
}

/** HostFS の全体の容量（4 MiB）を、空きが free バイトになるまで、1 MiB までのファイル（/home/fill0〜）で使う。 */
export function fillFs(fs: HostFs, free = 0): void {
  let fill = HOST_FS_MAX_TOTAL_BYTES - usedBytes(fs) - free;
  for (let index = 0; fill > 0; index++) {
    const size = Math.min(fill, HOST_FS_MAX_FILE_BYTES);
    expect(fs.writeFile(`/home/fill${index}`, new Uint8Array(size)).ok).toBe(true);
    fill -= size;
  }
  expect(usedBytes(fs)).toBe(HOST_FS_MAX_TOTAL_BYTES - free);
}

/**
 * HostFS のすべてのファイルとディレクトリ（パス → ファイルは中身の SHA-256、ディレクトリは 'dir'）。操作の前と後を
 * 比べて、ほかのファイルが変わっていないことを見る。except のパスは入れない。
 */
export function fileDigests(fs: HostFs, except: readonly string[] = [], path = '/'): Record<string, string> {
  const list = fs.list(path);
  if (!list.ok) {
    throw new Error(`cannot list ${path}`);
  }
  const digests: Record<string, string> = {};
  for (const entry of list.value) {
    const child = `${path === '/' ? '' : path}/${entry.name}`;
    if (except.includes(child)) {
      continue;
    }
    if (entry.kind === 'directory') {
      digests[child] = 'dir';
      Object.assign(digests, fileDigests(fs, except, child));
    } else {
      digests[child] = createHash('sha256').update(readFile(fs, child)).digest('hex');
    }
  }
  return digests;
}
