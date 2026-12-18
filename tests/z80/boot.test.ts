// Phase 1: 起動の表示・プロンプト・行の入力・Ctrl-C・予期しない RST を、Z80 で動かして確かめる。
// （docs/architecture.md の 3.1・3.6・3.7、AD-04。docs/syscall.md の 4.2。docs/bios.md の 9 章）
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { IODevice } from '@z80-lens/core';
import { LrexMachine, lf } from './machine';

const VERSION = readFileSync(new URL('../../VERSION', import.meta.url), 'utf8').trim();
const PROMPT = 'lrex:/$ ';

function banner(storage: string): string {
  return [
    `LrexOS v${VERSION}`,
    'Copyright (c) 2026 rex0220',
    'Licensed under the MIT License.',
    '',
    'Platform : Z80-Lens',
    'CPU      : Z80',
    'Memory   : 64 KiB',
    `Storage  : ${storage}`,
    '',
    PROMPT,
  ].join('\n');
}

const HOSTFS_PORTS: readonly number[] = Array.from({ length: 16 }, (_, index) => 0x40 + index);

/** 接続の手順（RESET・GET_VERSION）にだけ答える、試験用の HostFS。 */
class VersionOnlyHostFs implements IODevice {
  readonly commands: number[] = [];
  private status = 0x00;
  private argument = 0;

  constructor(private readonly version: number) {}

  read(port: number): number {
    switch (port) {
      case 0x40:
        return this.status;
      case 0x46:
        return this.argument & 0xFF;
      case 0x47:
        return (this.argument >> 8) & 0xFF;
      default:
        return 0x00;
    }
  }

  write(port: number, value: number): void {
    if (port !== 0x40) {
      return;
    }
    this.commands.push(value);
    this.status = 0x00;
    this.argument = value === 0x02 ? this.version : 0;
  }
}

describe('起動（要件 BOOT-01〜BOOT-03）', () => {
  it('HostFS が無いボードでも、起動の表示とプロンプトを出して、入力を待つ', () => {
    const machine = new LrexMachine();
    expect(machine.boot.halted).toBe(false);
    expect(lf(machine.boot.text)).toBe(banner('none (HostFS not found)'));
  });

  it('コンソールへの出力では、LF を CR LF に変える（要件 CON-02）', () => {
    const machine = new LrexMachine();
    expect(machine.boot.text).toContain(`LrexOS v${VERSION}\r\nCopyright`);
    expect(machine.boot.text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  it('HostFS があれば、RESET の後に GET_VERSION を送り、版を表示する', () => {
    const hostfs = new VersionOnlyHostFs(1);
    const machine = new LrexMachine({ devices: [[HOSTFS_PORTS, hostfs]] });
    expect(lf(machine.boot.text)).toBe(banner('HostFS (protocol 1)'));
    expect(hostfs.commands).toEqual([0x01, 0x02]);
  });

  it('HostFS の版が合わなければ、理由を表示して起動する', () => {
    const machine = new LrexMachine({ devices: [[HOSTFS_PORTS, new VersionOnlyHostFs(2)]] });
    expect(lf(machine.boot.text)).toBe(banner('none (HostFS protocol 2 not supported)'));
  });

  it('起動のときに Break を消し、先に打たれた文字は残す（docs/bios.md の 3 章）', () => {
    const machine = new LrexMachine({
      beforeBoot: (board) => {
        board.uart.receive([0x61, 0x62]);
        board.uart.sendBreak(); // Break のフラグと、文字 0x03
      },
    });
    // 先に打った ab がエコーされる。0x03 は制御文字として無視され、^C は出ない。
    expect(lf(machine.boot.text)).toBe(`${banner('none (HostFS not found)')}ab`);
    expect(machine.board.uart.getState().breakDetected).toBe(false);
  });
});

describe('行の入力（要件 CON-03、CON-04）', () => {
  it('打った文字をエコーし、改行でプロンプトに戻る', () => {
    const machine = new LrexMachine();
    expect(machine.type('abc')).toBe('abc');
    expect(machine.type('\r')).toBe(`\n${PROMPT}`);
  });

  it('CR・LF・CR LF のどれも、1 つの改行になる（docs/syscall.md の SC-18）', () => {
    const machine = new LrexMachine();
    expect(machine.type('a\r')).toBe(`a\n${PROMPT}`);
    expect(machine.type('b\n')).toBe(`b\n${PROMPT}`);
    expect(machine.type('c\r\n')).toBe(`c\n${PROMPT}`);
    // CR の後の LF が、遅れて届く場合
    expect(machine.type('d\r')).toBe(`d\n${PROMPT}`);
    expect(machine.type('\n')).toBe('');
    // LF が 2 つなら、空の行が 1 つ
    expect(machine.type('\n\n')).toBe(`\n${PROMPT}\n${PROMPT}`);
  });

  it('BS と DEL で 1 文字を消す。行が空のときは何もしない', () => {
    const machine = new LrexMachine();
    expect(machine.type('ab\x08')).toBe('ab\b \b');
    expect(machine.type('\x7F')).toBe('\b \b');
    expect(machine.type('\x08')).toBe('');
    expect(machine.type('\x7F')).toBe('');
  });

  it('127 文字を超える入力は受け付けず、エコーもしない', () => {
    const machine = new LrexMachine();
    expect(machine.type('x'.repeat(127))).toBe('x'.repeat(127));
    expect(machine.type('yz')).toBe('');
    // 1 文字を消すと、1 文字だけ入る
    expect(machine.type('\x08q!')).toBe('\b \bq');
    expect(machine.type('\r')).toBe(`\n${PROMPT}`);
  });

  it('TAB と 0x80 以上は文字として受け、ほかの制御文字は無視する', () => {
    const machine = new LrexMachine();
    expect(machine.type('a\tb')).toBe('a\tb');
    expect(machine.type('\x01\x03\x1B\x00')).toBe('');
    expect(machine.type('\xE3\x81\x82')).toBe('\xE3\x81\x82');
  });

  it('シェルの行の入力では、Ctrl-D を無視する（行の先頭でも、途中でも）', () => {
    const machine = new LrexMachine();
    expect(machine.type('\x04')).toBe('');
    expect(machine.type('a\x04b\r')).toBe(`ab\n${PROMPT}`);
  });
});

describe('Ctrl-C（要件 CON-05。docs/architecture.md の 3.6）', () => {
  it('行の入力中に受けたら、行を捨てて ^C を出し、新しいプロンプトを出す', () => {
    const machine = new LrexMachine();
    expect(machine.type('abc')).toBe('abc');
    expect(machine.sendBreak()).toBe(`^C\n${PROMPT}`);
    expect(machine.board.uart.getState().breakDetected).toBe(false);
    // 捨てた行は残っていない: 次の行は、127 文字まで入る
    expect(machine.type('x'.repeat(127))).toBe('x'.repeat(127));
  });

  it('先に打った文字が読まれていなくても、すべて捨てる', () => {
    const machine = new LrexMachine();
    machine.board.uart.receive(Array.from('lost', (c) => c.charCodeAt(0)));
    expect(machine.sendBreak()).toBe(`^C\n${PROMPT}`);
    expect(machine.board.uart.getState().rxCount).toBe(0);
  });

  it('Ctrl-C の後に打った文字は、新しい行に入る', () => {
    const machine = new LrexMachine();
    machine.type('abc');
    machine.sendBreak();
    expect(machine.type('ok\r')).toBe(`ok\n${PROMPT}`);
  });

  it('受信 FIFO が満杯で、文字 0x03 が入らなくても、同じに動く', () => {
    const machine = new LrexMachine();
    const capacity = machine.board.uart.getState().rxCapacity;
    machine.board.uart.receive(new Array<number>(capacity).fill(0x61));
    expect(machine.board.uart.getState().rxCount).toBe(capacity);
    expect(machine.sendBreak()).toBe(`^C\n${PROMPT}`);
    expect(machine.board.uart.getState().rxCount).toBe(0);
    expect(machine.type('ok\r')).toBe(`ok\n${PROMPT}`);
  });

  it('続けて 2 回受けても、止まらない', () => {
    const machine = new LrexMachine();
    expect(machine.sendBreak()).toBe(`^C\n${PROMPT}`);
    expect(machine.sendBreak()).toBe(`^C\n${PROMPT}`);
    machine.board.uart.sendBreak();
    machine.board.uart.sendBreak();
    expect(lf(machine.run().text)).toBe(`^C\n${PROMPT}`);
  });

  it('CR の後の Ctrl-C は、CR の印を消す（次の LF は、空の行になる）', () => {
    const machine = new LrexMachine();
    machine.type('a\r');
    machine.sendBreak();
    expect(machine.type('\n')).toBe(`\n${PROMPT}`);
  });
});

describe('予期しない RST（docs/architecture.md の AD-04）', () => {
  it('RST 38h を実行すると、番地を表示して止まる', () => {
    const machine = new LrexMachine();
    machine.board.memory.load(0x0100, [0xFF]); // RST 38h
    machine.board.cpu.setState({ PC: 0x0100, SP: 0x9F00 });
    const result = machine.run();
    expect(result.halted).toBe(true);
    expect(lf(result.text)).toBe('\nunexpected rst at 0x0100\n');
  });

  it('スタックが壊れていても、表示して止まる', () => {
    const machine = new LrexMachine();
    machine.board.memory.load(0x9000, [0xD7]); // RST 10h
    machine.board.cpu.setState({ PC: 0x9000, SP: 0xA002 }); // 戻り先が OS のコードの上に積まれる
    const result = machine.run();
    expect(result.halted).toBe(true);
    expect(lf(result.text)).toBe('\nunexpected rst at 0x9000\n');
  });
});
