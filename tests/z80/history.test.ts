// 本物の OS とコマンドを、実行の履歴の中で行き来する（要件 TST-02 の 8・9、HIS-01、HIS-02、HIS-05、DEV-01。
// Phase 6 Step 1。docs/architecture.md の 9 章・付録 D）。
//
// Z80-Lens のテスト（tests/lrexos/）は、手で組み立てた短いプログラムで、HostFS のすべてのコマンドと、すべての入口を
// 確かめている。ここでは、LrexOS のシェルと外部コマンドが実際に動いた記録で、同じことが成り立つのを確かめる:
// 戻っても進んでも、HostFS（ファイル・ハンドル・レジスタ・コマンドの数）が動かず、CPU・メモリ・LED だけが、その時の
// 状態になる。過去の位置からは、入力もホストの側の変更もできない。最新の位置へ戻れば、続きが動く。
import { readFileSync } from 'node:fs';
import { HostFsChangeError, PastPositionError, runBatch } from '@z80-lens/core';
import type { HostFs } from '@z80-lens/hostfs';
import { describe, expect, it } from 'vitest';
import { bytes, fileDigests, readFile } from './commands';
import { LrexMachine, PROMPT, hostFsWith } from './machine';

const ROOTFS = readFileSync(new URL('../../build/rootfs.json', import.meta.url), 'utf8');

/** 履歴に持つ命令の数。下の筋書き（約 12.7 万命令。実測）のすべてが入る。 */
const CAPACITY = 200_000;

/** 記録する行。ファイルの作成・追記・写し・削除、パイプ、一覧、LED。 */
const LINES = [
  'mkdir /home/d',
  'echo one > /home/d/a',
  'echo two >> /home/d/a',
  'cat < /home/d/a | grep t > /home/d/b',
  'cp /home/d/a /home/d/c',
  'ls /home/d',
  'rm /home/d/a',
  'echo 170 > /dev/led',
] as const;

interface Recorded {
  readonly machine: LrexMachine;
  readonly fs: HostFs;
  /** 起動して入力を待っている時（履歴の位置 0）の、ゲストの状態。 */
  readonly start: ReturnType<typeof guest>;
}

/** CPU・メモリ・LED（履歴で戻るもの）。 */
function guest(machine: LrexMachine) {
  return {
    cpu: machine.board.cpu.getState(),
    memory: Buffer.from(machine.peek(0, 0x10000)).toString('latin1'),
    led: machine.board.leds.getState().value,
  };
}

/** HostFS の、外から見える状態の全部（履歴で戻らないもの）。 */
function host(machine: LrexMachine, fs: HostFs) {
  return { files: fileDigests(fs), revision: fs.revision(), handles: fs.handles(), device: machine.board.hostFs?.getState() };
}

function record(): Recorded {
  const fs = hostFsWith(ROOTFS);
  const machine = new LrexMachine({ hostFs: fs, historyCapacity: CAPACITY });
  const start = guest(machine);
  expect(machine.board.history.length).toBe(0);
  for (const line of LINES) {
    const output = line === 'ls /home/d' ? 'a  b  c\n' : '';
    expect(machine.line(line)).toBe(`${line}\n${output}${PROMPT}`);
  }
  expect(machine.board.history.length).toBeLessThan(CAPACITY); // 位置 0 は、起動の後のまま（古い記録を捨てていない）
  expect(new TextDecoder().decode(readFile(fs, '/home/d/b'))).toBe('two\n');
  expect(new TextDecoder().decode(readFile(fs, '/home/d/c'))).toBe('one\ntwo\n');
  return { machine, fs, start };
}

describe('記録した行の間を、行き来する（要件 HIS-01、DEV-01）', () => {
  it('始めまで戻ると CPU・メモリ・LED が戻り、HostFS は動かない。記録を当てて進むと、最新と同じになる', () => {
    const { machine, fs, start } = record();
    const { history } = machine.board;
    const length = history.length;
    const latest = { guest: guest(machine), host: host(machine, fs) };
    expect(latest.guest.led).toBe(170);
    expect(latest.host.device?.counters.commands).toBeGreaterThan(50);
    expect(latest.host.handles).toEqual([]);

    history.seek(0);
    expect(machine.board.gateState).toBe('past');
    expect(guest(machine)).toEqual(start);
    expect(host(machine, fs)).toEqual(latest.host);

    // 位置 0 から、連続実行で進む（記録を当てる）。最新に着く手前で止める
    while (history.position < length) {
      const steps = Math.min(5_000, length - history.position);
      expect(runBatch(machine.board, { maxSteps: steps }).steps).toBe(steps);
      expect(host(machine, fs)).toEqual(latest.host);
    }
    expect(machine.board.gateState).toBe('open');
    expect(guest(machine)).toEqual(latest.guest);

    // とびとびの移動と、1 命令ずつの Step Back・Step でも、同じ
    for (const position of [length - 1, 1, Math.floor(length / 2), Math.floor(length / 3), 0]) {
      history.seek(position);
      expect(host(machine, fs)).toEqual(latest.host);
    }
    history.seek(length);
    for (let count = 0; count < 200; count++) {
      expect(history.stepBack()).toBe(true);
    }
    for (let count = 0; count < 200; count++) {
      machine.board.step();
    }
    expect(history.position).toBe(length);
    expect({ guest: guest(machine), host: host(machine, fs) }).toEqual(latest);
  });

  it('HostFS の転送の途中（INIR・OTIR の間）の位置へ戻っても、HostFS は動かない', () => {
    const { machine, fs } = record();
    const latest = host(machine, fs);
    const { history } = machine.board;
    let visited = 0;
    for (const [name, repeat] of [['_hostfs_data_in', 0xb2], ['_hostfs_data_out', 0xb3]] as const) {
      const entry = machine.symbol(name);
      // 記録の中で、転送の関数に着いた位置を、新しいほうから 3 つ見つけ、INIR・OTIR がくり返している所まで進める
      let from = history.length;
      for (let count = 0; count < 3; count++) {
        history.seek(from);
        const found = history.find({ kind: 'pc', address: entry }, 'backward');
        if (found === undefined) {
          throw new Error(`${name} is not in the history`);
        }
        history.seek(found);
        for (let step = 0; step < 8; step++) {
          machine.board.step();
        }
        expect(machine.peek(machine.board.cpu.pc, 2)).toEqual([0xed, repeat]); // INIR・OTIR を、くり返している
        expect(machine.board.gateState).toBe('past');
        expect(host(machine, fs)).toEqual(latest);
        from = found;
        visited++;
      }
    }
    expect(visited).toBe(6);
    history.seek(history.length);
    expect(host(machine, fs)).toEqual(latest);
  });
});

describe('過去の位置からの新しい操作（要件 HIS-02、HIS-05）', () => {
  it('入力・Break・DIP・Reset・ホストの側の変更を、何も変えずに断る。最新の位置へ戻れば、続きが動く', () => {
    const { machine, fs } = record();
    const { board } = machine;
    const latest = { guest: guest(machine), host: host(machine, fs) };
    board.history.seek(Math.floor(board.history.length / 2));
    const past = { guest: guest(machine), position: board.history.position, uart: board.uart.getState(), dip: board.dip.getState() };
    const attempts: readonly (readonly [string, () => unknown])[] = [
      ['文字を打つ', () => board.uart.receive([0x6c, 0x73, 0x0d])],
      ['Break', () => board.uart.sendBreak()],
      ['DIP スイッチ', () => board.dip.toggle(0)],
      ['Reset', () => board.reset()],
      ['ファイルを置く', () => fs.writeFile('/home/new', bytes('x'))],
      ['Import', () => fs.importImage(bytes(ROOTFS))],
    ];
    for (const [label, attempt] of attempts) {
      expect(attempt, label).toThrow(PastPositionError);
      expect(
        { guest: guest(machine), position: board.history.position, uart: board.uart.getState(), dip: board.dip.getState() },
        label,
      ).toEqual(past);
      expect(host(machine, fs), label).toEqual(latest.host);
    }

    board.history.seek(board.history.length);
    expect(guest(machine)).toEqual(latest.guest);
    expect(machine.line('cat /home/d/b')).toBe(`cat /home/d/b\ntwo\n${PROMPT}`);
    expect(machine.line('echo new > /home/d/e')).toBe(`echo new > /home/d/e\n${PROMPT}`);
    expect(fileDigests(fs, ['/home/d/e'])).toEqual(latest.host.files);
    expect(new TextDecoder().decode(readFile(fs, '/home/d/e'))).toBe('new\n');
  });
});

describe('HostFS の転送の途中（要件 HIS-05）', () => {
  it('cat が読んでいる途中で止めると、アップロードを断る。続ければ、出力は変わらず、終われば置ける', () => {
    const fs = hostFsWith(ROOTFS);
    expect(fs.writeFile('/home/text', bytes('milk\neggs\n')).ok).toBe(true);
    const machine = new LrexMachine({ hostFs: fs });
    const refusals: unknown[] = [];
    machine.board.uart.receive([...bytes('cat /home/text\r')]);
    const result = machine.runStopping([machine.symbol('_hostfs_data_in')], () => {
      // 転送の関数の入口: READ のコマンドは済み、読んでいないバイトが残っている
      try {
        fs.writeFile('/home/new', bytes('x'));
      } catch (error) {
        refusals.push(error instanceof HostFsChangeError ? error.reason : error);
      }
    });
    expect(result.text.replace(/\r\n/g, '\n')).toBe(`cat /home/text\nmilk\neggs\n${PROMPT}`);
    expect(refusals.length).toBeGreaterThan(5); // LRX のヘッダとイメージと、ファイル
    expect(new Set(refusals)).toEqual(new Set(['transfer-in-progress']));
    expect(fs.stat('/home/new').ok).toBe(false);
    expect(fs.writeFile('/home/new', bytes('x')).ok).toBe(true);
    expect(machine.line('cat /home/new')).toBe(`cat /home/new\nx${PROMPT}`);
  });
});
