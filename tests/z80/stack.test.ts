// OS のスタックの使用量を測る（docs/architecture.md の AD-03。要件 MEM-03、MSR-01）。
//
// スタックの領域（0xFC00〜0xFFFF）の使っていない部分を 0xAA で埋めておき、動かした後に、書き換わった
// いちばん下の番地から使用量を出す。場面ごとに埋め直すので、場面ごとの深さが分かる。
// 768 B（1 KiB の 75%）を超えたら失敗にする。測った値は build/stack.txt に書く（CI の記録に残す）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { HOSTFS_PORTS, KSTACK_END, KSTACK_START, LrexMachine, VERSION, VersionOnlyHostFs } from './machine';

const STACK_SIZE = KSTACK_END - KSTACK_START;
/** テストが失敗にする使用量（AD-03）。 */
const STACK_ALARM = 768;

const measured: [string, number][] = [];

function record(name: string, used: number): number {
  measured.push([name, used]);
  return used;
}

/** 入力待ちの machine で、action の間にいちばん深くなったスタックの使用量を測る。 */
function measure(name: string, machine: LrexMachine, action: () => void): number {
  machine.refillStack();
  action();
  return record(name, machine.stackUsed());
}

/** Phase 1 のシェルの場面（名前と、すること）。 */
const SCENES: readonly (readonly [string, (machine: LrexMachine) => void])[] = [
  ['idle (waiting for input)', (machine) => void machine.type('')],
  ['line editing (BS, DEL, TAB, 130 chars)', (machine) => void machine.type(`abc\x08\x7F\tdef${'x'.repeat(130)}\r`)],
  ['empty line', (machine) => void machine.line('')],
  ['help', (machine) => void machine.line('help')],
  ['echo (16 arguments)', (machine) => void machine.line('echo 1 2 3 4 5 6 7 8 9 a b c d e f')],
  ['echo (127 characters, quotes)', (machine) => void machine.line(`echo "${'x'.repeat(60)}" '${'y'.repeat(57)}'`)],
  ['unknown command', (machine) => void machine.line('nosuch')],
  ['redirection (not implemented)', (machine) => void machine.line('echo a > out')],
  ['line error: unterminated quote', (machine) => void machine.line('echo "abc')],
  ['line error: too many redirections', (machine) => void machine.line('echo a > b > c')],
  ['line error: missing file name', (machine) => void machine.line('echo a >')],
  ['line error: missing command', (machine) => void machine.line('> out')],
  ['line error: too many arguments', (machine) => void machine.line('echo 1 2 3 4 5 6 7 8 9 a b c d e f g')],
  ['Ctrl-C in a line', (machine) => { machine.type('abc'); machine.sendBreak(); }],
  ['reboot', (machine) => void machine.line('reboot')],
];

describe('OS のスタックの使用量（要件 MEM-03）', () => {
  afterAll(() => {
    const maximum = Math.max(...measured.map(([, used]) => used));
    const lines = [`LrexOS ${VERSION} stack report`, '', 'scene                                       used'];
    for (const [name, used] of measured) {
      lines.push(`${name.padEnd(42)}${String(used).padStart(6)} B`);
    }
    lines.push('');
    lines.push(`maximum ${maximum} B of ${STACK_SIZE} B (the tests fail above ${STACK_ALARM} B)`);
    mkdirSync(new URL('../../build/', import.meta.url), { recursive: true });
    writeFileSync(new URL('../../build/stack.txt', import.meta.url), `${lines.join('\n')}\n`);
  });

  it('起動して、プロンプトを出すまで（HostFS が無い・ある・版が合わない）', () => {
    const none = record('boot (no HostFS)', new LrexMachine().stackUsed());
    expect(none).toBeGreaterThan(0);
    expect(none).toBeLessThanOrEqual(STACK_ALARM);
    for (const version of [1, 65535]) {
      const machine = new LrexMachine({ devices: [[HOSTFS_PORTS, new VersionOnlyHostFs(version)]] });
      expect(record(`boot (HostFS protocol ${version})`, machine.stackUsed())).toBeLessThanOrEqual(STACK_ALARM);
    }
  });

  it('シェルの場面ごと（コマンド・行の誤り・行の編集・Ctrl-C・reboot）', () => {
    const machine = new LrexMachine();
    for (const [name, action] of SCENES) {
      const used = measure(name, machine, () => action(machine));
      expect(used, name).toBeGreaterThan(0);
      expect(used, name).toBeLessThanOrEqual(STACK_ALARM);
    }
  });

  it('同じ場面をくり返しても、reboot をはさんでも、使用量は増えない', () => {
    const machine = new LrexMachine();
    const round = () => Math.max(...SCENES.map(([, action]) => {
      machine.refillStack();
      action(machine);
      return machine.stackUsed();
    }));
    const first = round();
    expect(round()).toBe(first);
    expect(round()).toBe(first);
  });

  it('予期しない RST は、スタックを初めから使い直す（アプリの SP を使わない）', () => {
    const machine = new LrexMachine();
    machine.refillStack(true);
    machine.board.memory.load(0x0100, [0xFF]); // RST 38h
    machine.board.cpu.setState({ PC: 0x0100, SP: 0x9F00 });
    expect(machine.run().halted).toBe(true);
    const used = record('unexpected RST', machine.stackUsed());
    expect(used).toBeGreaterThan(0);
    expect(used).toBeLessThanOrEqual(STACK_ALARM);
    // アプリの領域のスタックには、RST の戻り先（0x0101）の 2 バイトだけが積まれる
    expect(machine.board.memory.peek(0x9EFE)).toBe(0x01);
    expect(machine.board.memory.peek(0x9EFF)).toBe(0x01);
  });

  it('起動からすべての場面を通しても、スタックの領域を使い切らない', () => {
    // 埋め直さずに通す: いちばん深いところが、0xFC00（変数の領域との境）に届かない
    const machine = new LrexMachine();
    for (const [, action] of SCENES) {
      action(machine);
    }
    const used = record('whole session (boot and all scenes)', machine.stackUsed());
    expect(used).toBeLessThanOrEqual(STACK_ALARM);
    expect(machine.board.memory.peek(KSTACK_START)).toBe(0xAA);
  });
});
