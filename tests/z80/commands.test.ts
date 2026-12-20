// 外部コマンド（C のアプリ）を、シェルの行で動かして確かめる（Phase 3 Step 3 は hello。Step 4 で ls・cat を足す）。
//
// コマンドは make apps が作った build/bin/*.lrx を、HostFS の /bin に置いて使う。
// 出力のエラーは、待っている OS の FD 1 を、k_close と k_open（直接呼ぶ）で差し替えて起こす（リダイレクトは
// Phase 4。差し替えた FD は、行の前後の控えと後始末（AD-06）で、そのまま次の行にも残る）。
// 終了の値は、program_exit に着いた時の HL で見る（シェルは終了コードを表示しない。要件 SH-06）。
//
// docs/syscall.md の 8 章（hello、SC-21、SC-31）、要件 8.2、SH-04、SH-05、ERR-03、CMD-03。
import { describe, expect, it } from 'vitest';
import { O } from './bios';
import { cApp } from './apps';
import { Kernel } from './kernel';
import { fsWithPrograms } from './lrx';
import { LrexMachine, PROMPT, lf } from './machine';
import { HOST_FS_MAX_FILE_BYTES, HOST_FS_MAX_TOTAL_BYTES } from '@z80-lens/hostfs';
import type { HostFs } from '@z80-lens/hostfs';

const hello = cApp('bin', 'hello');
const GREETING = 'Hello from a C application!';

function boot(fs: HostFs = fsWithPrograms({ '/bin/hello': hello.lrx })): LrexMachine {
  return new LrexMachine({ hostFs: fs });
}

/** 行を打ち、エコーの後の出力と、program_exit に着いた時の HL（終了の値）を返す。 */
function runWithStatus(machine: LrexMachine, text: string): { output: string; status: number | undefined } {
  let status: number | undefined;
  machine.board.uart.receive(Array.from(`${text}\r`, (c) => c.charCodeAt(0)));
  const whole = lf(
    machine.runStopping([machine.symbol('_program_exit')], () => {
      const state = machine.board.cpu.getState();
      status = (((state.H << 8) | state.L) ^ 0x8000) - 0x8000;
    }).text,
  );
  expect(whole.startsWith(`${text}\n`)).toBe(true);
  return { output: whole.slice(text.length + 1), status };
}

/** 待っている OS の FD 1 を閉じて、path を flags で開き直す（空いている最小の番号の 1 に入る）。 */
function replaceStdout(machine: LrexMachine, path: string, flags: number): void {
  const k = new Kernel(machine);
  expect(k.close(1)).toBe(0);
  expect(k.open(path, flags)).toBe(1);
}

describe('hello（要件 8.2。docs/syscall.md の 8 章）', () => {
  it('あいさつの文を 1 行出して、0 で終わる', () => {
    const machine = boot();
    expect(runWithStatus(machine, 'hello')).toEqual({ output: `${GREETING}\n${PROMPT}`, status: 0 });
  });

  it('引数を 1 つずつ、打たれたままの文字列で、1 行ずつ出す（argv[0] は出さない。空の引数は空の行）', () => {
    const machine = boot();
    expect(runWithStatus(machine, 'hello a "b  c" \'\' x')).toEqual({ output: `${GREETING}\na\nb  c\n\nx\n${PROMPT}`, status: 0 });
    const many = '1 2 3 4 5 6 7 8 9 a b c d e f'; // コマンド名と合わせて 16 個（要件 MEM-05）
    expect(runWithStatus(machine, `hello ${many}`).output).toBe(`${GREETING}\n${many.split(' ').join('\n')}\n${PROMPT}`);
  });

  it('打ち方（/bin/hello、cd した先からの相対パス）によらず、同じに動く（AD-28）', () => {
    const machine = boot();
    const expected = `${GREETING}\nz\n`;
    expect(runWithStatus(machine, '/bin/hello z').output).toBe(`${expected}${PROMPT}`);
    expect(machine.line('cd /bin')).toBe('cd /bin\nlrex:/bin$ ');
    expect(runWithStatus(machine, './hello z').output).toBe(`${expected}lrex:/bin$ `);
  });

  it('出力のエラー: "hello: <文>" を FD 2 に出して、1 で終わる（SC-21、SC-31。名前は打ち方によらず hello）', () => {
    const machine = boot();
    // Phase 3 の /dev/led は、write が ENOSYS（docs/architecture.md の 10 章。Phase 4 で EINVAL になる）
    replaceStdout(machine, '/dev/led', O.WRITE);
    expect(runWithStatus(machine, 'hello')).toEqual({ output: `hello: Function not implemented\n${PROMPT}`, status: 1 });
    expect(runWithStatus(machine, '/bin/hello a')).toEqual({ output: `hello: Function not implemented\n${PROMPT}`, status: 1 });
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('容量を使い切った FS で、大きさ 0 のファイルへの出力は、"hello: No space left on device" で 1 で終わる', () => {
    const fs = fsWithPrograms({ '/bin/hello': hello.lrx, '/home/f': [] });
    fillFs(fs);
    const machine = boot(fs);
    replaceStdout(machine, '/home/f', O.WRITE);
    expect(runWithStatus(machine, 'hello')).toEqual({ output: `hello: No space left on device\n${PROMPT}`, status: 1 });
    expect(fs.readFile('/home/f')).toEqual({ ok: true, value: new Uint8Array() });
    // 1 バイトの空きを作ると、1 バイトだけ書けて、次の write が ENOSPC になる（lrx_write_all が残りを書きに行く）
    expect(fs.writeFile('/home/fill0', new Uint8Array(fileSize(fs, '/home/fill0') - 1)).ok).toBe(true);
    expect(runWithStatus(machine, 'hello')).toEqual({ output: `hello: No space left on device\n${PROMPT}`, status: 1 });
    expect(fs.readFile('/home/f')).toEqual({ ok: true, value: new TextEncoder().encode('H') });
  });
});

/** HostFS の全体の容量（4 MiB）を、1 MiB までのファイル（/home/fill0〜）で使い切る。 */
function fillFs(fs: HostFs): void {
  // 今あるファイル: /bin/hello と /home/readme.txt（"hi\n"）と、空の /home/f（fsWithPrograms）
  let free = HOST_FS_MAX_TOTAL_BYTES - hello.lrx.length - 3;
  for (let index = 0; free > 0; index++) {
    const size = Math.min(free, HOST_FS_MAX_FILE_BYTES);
    expect(fs.writeFile(`/home/fill${index}`, new Uint8Array(size)).ok).toBe(true);
    free -= size;
  }
  expect(fs.writeFile('/home/f', new Uint8Array(1)).ok).toBe(false); // 使い切った
}

function fileSize(fs: HostFs, path: string): number {
  const read = fs.readFile(path);
  if (!read.ok) {
    throw new Error(`cannot read ${path}`);
  }
  return read.value.length;
}
