// 1b（と 1a の続き）: 常駐部分の骨格を、起動からシェルの操作・外部プログラムの実行まで動かし、
// OS のスタックの使用量を測る（RAM を 0xAA で埋めて起動し、書き換わったいちばん下の番地を見る）。
import { beforeAll, describe, expect, it } from 'vitest';
import { Board, runBatch } from '@z80-lens/core';
import { HOSTFS_PORTS } from './fake-hostfs';
import { TreeHostFs } from './fake-tree-hostfs';
import { loadIhx, readNoi } from './harness';
import { buildLrx } from './lrx';

const symbols = readNoi('kproto.noi');
function symbol(name: string): number {
  const value = symbols.get(name);
  if (value === undefined) {
    throw new Error(`${name} is not in kproto.noi`);
  }
  return value;
}
const WAIT_START = symbol('_con_getc');
const LAST_STATUS = symbol('_k_last_status');
const DATA_END = symbol('s__DATA') + symbol('l__DATA');
const STACK_FILL_FROM = 0xF400;
const FILL = 0xAA;
const SLICE = 66_000; // 4 MHz の 1 フレームほど

class Machine {
  readonly board = new Board({ mode: 'cpm' });
  readonly fs = new TreeHostFs();
  output = '';
  bootTStates = 0;

  constructor() {
    this.board.history.setRecording(false);
    this.board.loadProgram(loadIhx('kproto.ihx'));
    this.board.memory.load(STACK_FILL_FROM, new Array<number>(0x10000 - STACK_FILL_FROM).fill(FILL));
    this.board.io.attach(HOSTFS_PORTS, this.fs);
    this.fs.mkdirs('/bin', '/dev', '/etc', '/home', '/tmp').put('/home/readme.txt', 'Welcome to LrexOS.\n');
    this.fs.put('/bin/hello', buildLrx('hello'));
    this.bootTStates = this.run().tStates;
  }

  /**
   * 入力待ちに入るまで動かす。_con_getc の入口で止め、受信した文字が残っていなければ入力待ち。
   * tStates は、入力待ちの入口に着くまでの T ステート（入力待ちの空回りは含まない）。
   */
  run(limit = 400_000_000): { text: string; tStates: number } {
    let text = '';
    let tStates = 0;
    const breakpoints = new Set([WAIT_START]);
    let first = true;
    while (tStates < limit) {
      const summary = runBatch(this.board, { maxTStates: SLICE, breakpoints, ignoreBreakpointAtStart: first });
      first = false;
      tStates += summary.tStates;
      text += String.fromCharCode(...this.board.uart.takeOutput());
      if (this.board.cpu.pc === WAIT_START && this.board.uart.getState().rxCount === 0) {
        this.output += text;
        return { text, tStates };
      }
      if (this.board.cpu.pc === WAIT_START) {
        first = true; // 文字が残っている: この入口は飛ばして読ませる
      }
    }
    throw new Error(`no prompt; output so far: ${JSON.stringify(text)}`);
  }

  get lastStatus(): number {
    const value = this.board.memory.peek(LAST_STATUS) | (this.board.memory.peek(LAST_STATUS + 1) << 8);
    return value >= 0x8000 ? value - 0x10000 : value;
  }

  /** 1 行打って、プロンプトに戻るまでの出力（打った文字のエコーと、改行は LF にそろえる）。 */
  line(text: string): string {
    this.board.uart.receive(Array.from(`${text}\r`, (c) => c.charCodeAt(0)));
    return this.run().text.replace(/\r\n/g, '\n');
  }

  /** OS のスタックで、書き換わったいちばん下の番地。 */
  lowestTouched(): number {
    for (let address = STACK_FILL_FROM; address < 0x10000; address++) {
      if (this.board.memory.peek(address) !== FILL) {
        return address;
      }
    }
    return 0x10000;
  }
}

let machine: Machine;

beforeAll(() => {
  machine = new Machine();
});

describe('1b: 起動とシェル', () => {
  it('起動して、プロンプトを出す', () => {
    expect(machine.output.replace(/\r\n/g, '\n')).toBe('LrexOS proto\nlrex:/$ ');
  });

  it('組み込み: help・pwd・cd', () => {
    expect(machine.line('help')).toContain('Built-in: help cd pwd echo reboot');
    expect(machine.line('cd /home')).toBe('cd /home\nlrex:/home$ ');
    expect(machine.line('pwd')).toBe('pwd\n/home\nlrex:/home$ ');
    expect(machine.line('cd ../tmp/../home')).toBe('cd ../tmp/../home\nlrex:/home$ ');
  });

  it('リダイレクト: > と >>（ファイルの中身は LF のまま）', () => {
    machine.line('echo Hello, LrexOS! > hello.txt');
    machine.line('echo "World  !" >> hello.txt');
    expect(machine.fs.text('/home/hello.txt')).toBe('Hello, LrexOS!\nWorld  !\n');
  });

  it('デバイスファイル: echo 255 > /dev/led、範囲外は LED を変えない', () => {
    machine.line('echo 255 > /dev/led');
    expect(machine.board.leds.value).toBe(255);
    machine.line('echo 300 > /dev/led');
    expect(machine.board.leds.value).toBe(255);
    machine.line('echo 18 > /dev/led');
    expect(machine.board.leds.value).toBe(18);
  });

  it('誤り: 無いディレクトリ、無いコマンド、閉じていない引用符', () => {
    expect(machine.line('cd /nope')).toContain('cd: No such file or directory');
    expect(machine.line('foo')).toContain('foo: No such file or directory');
    expect(machine.line('echo "x')).toContain('sh: Invalid argument');
  });
});

describe('1a / 1b: 外部の C プログラム（LRX・RST 08h のシステムコール・exit）', () => {
  it('hello を引数つきで実行し、プロンプトへ戻る', () => {
    const before = machine.board.uart.getState();
    expect(before.rxCount).toBe(0);
    const text = machine.line('hello a "b c"');
    expect(text).toBe('hello a "b c"\nHello, LrexOS!\na\nb c\nLrexOS 0.0.0-proto z80\nlrex:/home$ ');
  });

  it('main の戻り値が終了コードになる。2 回目も 7（読み込みのたびに BSS を 0 にしている）', () => {
    machine.line('hello');
    expect(machine.lastStatus).toBe(7);
    machine.line('hello');
    expect(machine.lastStatus).toBe(7);
  });

  it('壊れた LRX は実行しない（Not executable）、大きすぎる LRX は Out of memory', () => {
    const good = buildLrx('hello');
    const badMagic = [...good];
    badMagic[0] = 0x00;
    machine.fs.put('/bin/bad', badMagic);
    expect(machine.line('bad')).toContain('bad: Not executable');
    expect(machine.lastStatus).toBe(-8);
    const truncated = good.slice(0, good.length - 1);
    machine.fs.put('/bin/short', truncated);
    expect(machine.line('short')).toContain('short: Not executable');
    const huge = [...good];
    huge[16] = 0x00; // stack_size（ヘッダの 16〜17 バイト目）= 0xA000
    huge[17] = 0xA0;
    machine.fs.put('/bin/huge', huge);
    expect(machine.line('huge')).toContain('huge: Out of memory');
    expect(machine.fs.openHandles).toBe(0);
  });

  it('外部プログラムの出力をファイルへ（> /tmp/out.txt）', () => {
    machine.line('hello > /tmp/out.txt');
    expect(machine.fs.text('/tmp/out.txt')).toBe('Hello, LrexOS!\nLrexOS 0.0.0-proto z80\n');
  });

  it('続けて何度実行しても、HostFS のハンドルを残さない（資源の解放）', () => {
    for (let index = 0; index < 5; index++) {
      machine.line('hello');
    }
    expect(machine.fs.openHandles).toBe(0);
  });
});

describe('1b: 測定（記録用）', () => {
  it('OS のスタックの使用量と、起動・実行の時間', () => {
    const lowest = machine.lowestTouched();
    const used = 0x10000 - lowest;
    const start = performance.now();
    machine.board.uart.receive(Array.from('hello\r', (c) => c.charCodeAt(0)));
    const { text: execText, tStates: execTStates } = machine.run();
    console.log(
      `[1b] data end 0x${DATA_END.toString(16)}, stack lowest 0x${lowest.toString(16)} (${used} bytes), ` +
        `boot ${machine.bootTStates} T (${(machine.bootTStates / 4000).toFixed(2)} ms @4MHz), ` +
        `hello ${execTStates} T (${(execTStates / 4000).toFixed(2)} ms @4MHz), wall ${(performance.now() - start).toFixed(1)} ms`,
    );
    expect(execText).toContain('Hello, LrexOS!');
    expect(lowest).toBeGreaterThan(DATA_END);
    expect(used).toBeLessThan(1024);
  });
});
