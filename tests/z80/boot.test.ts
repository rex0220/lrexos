// 起動の表示・プロンプト・行の入力・Ctrl-C・予期しない RST を、Z80 で動かして確かめる。
// （docs/architecture.md の 3.1・3.6・3.7、AD-04。docs/syscall.md の 4.2。docs/bios.md の 9 章）
import { describe, expect, it } from 'vitest';
import { HOSTFS_PORTS, LrexMachine, PROMPT, VERSION, VersionOnlyHostFs, banner, lf } from './machine';

describe('起動（要件 BOOT-01〜BOOT-03）', () => {
  it('lrexos モードのボードで、本物の HostFS に接続し、版を表示して、入力を待つ', () => {
    const machine = new LrexMachine();
    expect(machine.boot.halted).toBe(false);
    expect(lf(machine.boot.text)).toBe(banner('HostFS (protocol 1)'));
    // 接続（RESET・GET_VERSION）は、ハンドルを残さず、FS の中身も変えない
    expect(machine.fs?.handles()).toEqual([]);
    expect(machine.fs?.list('/')).toEqual({ ok: true, value: [{ name: 'dev', kind: 'directory', size: 0 }] });
  });

  it('HostFS が無いボードでも、起動の表示とプロンプトを出して、入力を待つ', () => {
    const machine = new LrexMachine({ hostFs: 'none' });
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

  it('版 0 と答えるデバイスは、HostFS が無いのと同じ表示になる（docs/hostfs-protocol.md の HP-15）', () => {
    const device = new VersionOnlyHostFs(0);
    const machine = new LrexMachine({ devices: [[HOSTFS_PORTS, device]] });
    expect(lf(machine.boot.text)).toBe(banner('none (HostFS not found)'));
    expect(device.commands).toEqual([0x01, 0x02]);
    // ファイルの操作は EIO（Phase 1 では、外部コマンドの起動で見える）
    expect(machine.line('nosuch')).toBe(`nosuch\nnosuch: I/O error\n${PROMPT}`);
  });

  it('起動のたびに、変数の領域だけを 0 で埋めてから、共通の部分に入る（docs/architecture.md の 3.1）', () => {
    const machine = new LrexMachine();
    const start = machine.symbol('s__DATA');
    const end = machine.symbol('s__HEAP');
    expect(end - start).toBeGreaterThan(256);
    machine.poke(start - 1, new Uint8Array(end - start + 2).fill(0xa5));
    // reboot と同じ入口。フラグとレジスタは、起動の後に残った値（決まっていない）
    machine.board.cpu.setState({ PC: 0x0000, SP: 0x9f00, A: 0xff, F: 0xff, B: 0xff, C: 0xff, D: 0xff, E: 0xff, H: 0xff, L: 0xff });
    const seen: number[][] = [];
    machine.runStopping([machine.symbol('_kmain')], () => {
      seen.push(machine.peek(start - 1, end - start + 2));
    });
    expect(seen).toEqual([[0xa5, ...new Array<number>(end - start).fill(0), 0xa5]]);
  });

  it('起動のときに Break を消し、先に打たれた文字は残す（docs/bios.md の 3 章）', () => {
    const machine = new LrexMachine({
      beforeBoot: (board) => {
        board.uart.receive([0x61, 0x62]);
        board.uart.sendBreak(); // Break のフラグと、文字 0x03
      },
    });
    // 先に打った ab がエコーされる。0x03 は制御文字として無視され、^C は出ない。
    expect(lf(machine.boot.text)).toBe(`${banner('HostFS (protocol 1)')}ab`);
    expect(machine.board.uart.getState().breakDetected).toBe(false);
  });
});

describe('行の入力（要件 CON-03、CON-04）', () => {
  it('打った文字をエコーし、改行で行が決まって、プロンプトに戻る', () => {
    const machine = new LrexMachine();
    expect(machine.type('echo abc')).toBe('echo abc');
    expect(machine.type('\r')).toBe(`\nabc\n${PROMPT}`);
  });

  it('CR・LF・CR LF のどれも、1 つの改行になる（docs/syscall.md の SC-18）', () => {
    const machine = new LrexMachine();
    expect(machine.type('echo a\r')).toBe(`echo a\na\n${PROMPT}`);
    expect(machine.type('echo b\n')).toBe(`echo b\nb\n${PROMPT}`);
    expect(machine.type('echo c\r\n')).toBe(`echo c\nc\n${PROMPT}`);
    // CR の後の LF が、遅れて届く場合
    expect(machine.type('echo d\r')).toBe(`echo d\nd\n${PROMPT}`);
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
    // 行は、x が 126 個と q（シェルが /bin/<名前> を探す。名前の要素が 63 バイトを超える。AD-28）
    expect(machine.type('\r')).toBe(`\n${'x'.repeat(126)}q: File name too long\n${PROMPT}`);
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
    expect(machine.type('echo a\x04b\r')).toBe(`echo ab\nab\n${PROMPT}`);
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
    expect(machine.type('echo ok\r')).toBe(`echo ok\nok\n${PROMPT}`);
  });

  it('受信 FIFO が満杯で、文字 0x03 が入らなくても、同じに動く', () => {
    const machine = new LrexMachine();
    const capacity = machine.board.uart.getState().rxCapacity;
    machine.board.uart.receive(new Array<number>(capacity).fill(0x61));
    expect(machine.board.uart.getState().rxCount).toBe(capacity);
    expect(machine.sendBreak()).toBe(`^C\n${PROMPT}`);
    expect(machine.board.uart.getState().rxCount).toBe(0);
    expect(machine.type('echo ok\r')).toBe(`echo ok\nok\n${PROMPT}`);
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
    machine.type('echo a\r');
    machine.sendBreak();
    expect(machine.type('\n')).toBe(`\n${PROMPT}`);
  });
});

describe('テストの土台（docs/architecture.md の 6.1）', () => {
  it('Z80-Lens が実装していない命令に着いたら、番地とバイトを付けて、すぐに失敗する', () => {
    const machine = new LrexMachine();
    machine.board.memory.load(0x0100, [0xED, 0x00, 0x12, 0x34]); // ED 00 は、Z80-Lens に無い命令
    machine.board.cpu.setState({ PC: 0x0100 });
    expect(() => machine.run()).toThrow('unimplemented opcode at 0x0100: ED 00 12 34');
    expect(machine.board.cpu.pc).toBe(0x0100); // Z80-Lens は、状態を変えずに戻る
  });

  it('1 命令ずつ進める測り方（trackStack）でも、同じに失敗する', () => {
    const machine = new LrexMachine({ trackStack: true });
    machine.board.memory.load(0x0100, [0xED, 0x00, 0x00, 0x00]);
    machine.board.cpu.setState({ PC: 0x0100 });
    expect(() => machine.run()).toThrow('unimplemented opcode at 0x0100: ED 00 00 00');
  });

  it('1 命令ずつ進めても、出力と入力待ちの見つけ方は変わらない', () => {
    const fast = new LrexMachine();
    const slow = new LrexMachine({ trackStack: true });
    expect(slow.boot.text).toBe(fast.boot.text);
    expect(slow.boot.tStates).toBe(fast.boot.tStates);
    expect(slow.line('echo a  "b c"')).toBe(fast.line('echo a  "b c"'));
    expect(slow.sendBreak()).toBe(fast.sendBreak());
  });
});

describe('コンソールの受信（docs/bios.md の 3 章）', () => {
  // LrexMachine は、受信が空の間、bios_console_rx_ready の入口で止まる。「まだ無い」の答えは、直接呼んで確かめる
  it('bios_console_rx_ready は、受信が空なら 0、文字があれば 1（Break や送信の状態に左右されない）', () => {
    const machine = new LrexMachine();
    const ready = () => (machine.call('_bios_console_rx_ready').a);
    expect(ready()).toBe(0);
    machine.board.uart.receive([0x61]);
    expect(ready()).toBe(1);
    expect(machine.call('_bios_console_getc').a).toBe(0x61);
    expect(ready()).toBe(0);
    machine.board.uart.sendBreak(); // Break のフラグと、文字 0x03
    expect(machine.call('_bios_console_break').a).toBe(1);
    machine.call('_bios_console_cancel');
    expect(ready()).toBe(0);
    expect(machine.call('_bios_console_break').a).toBe(0);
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

  it('番地の 16 進の 4 桁を、上の桁から出す（数字と A〜F、終わりは NUL まで）', () => {
    for (const [address, digits] of [[0x1A2F, '1A2F'], [0x7E9D, '7E9D'], [0x0B40, '0B40']] as const) {
      const machine = new LrexMachine();
      machine.board.memory.load(address, [0xDF]); // RST 18h
      machine.board.cpu.setState({ PC: address, SP: 0x9F00 });
      const result = machine.run();
      expect(result.halted).toBe(true);
      expect(lf(result.text)).toBe(`\nunexpected rst at 0x${digits}\n`);
    }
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
