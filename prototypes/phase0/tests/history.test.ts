// 1d（前半）: 今の Z80-Lens（v1.7.0）の履歴と、HostFS の I/O の関係を、変更なしの core で確かめる。
//
// - 過去の位置からの Step / Run は、記録を当てるだけで、デバイスの read / write を呼ばない
// - 最新の位置に着いた後は、ふつうに実行する（ここで初めて HostFS が呼ばれる）
// - 過去の位置で人の入力があると、先の記録を捨てて分岐する。分岐の後の実行は、HostFS に同じ
//   コマンドをもう一度出す（HostFS は巻き戻らないので、中身が食い違う）＝ lrexos モードで禁止すべき経路
import { beforeEach, describe, expect, it } from 'vitest';
import { runBatch } from '@z80-lens/core';
import { FakeHostFs, HOSTFS_PORTS, pattern } from './fake-hostfs';
import { Lab, de, loadIhx, readNoi } from './harness';

const PROTO_READ = readNoi('xfer.noi').get('_proto_read') ?? 0;
const BUF = 0x3000;

let lab: Lab;
let device: FakeHostFs;

beforeEach(() => {
  lab = new Lab('cpm', true);
  lab.load(loadIhx('xfer.ihx'));
  device = new FakeHostFs();
  device.source = pattern(300, 4);
  lab.attach(HOSTFS_PORTS, device);
});

/** 300 バイトのファイルを読む（記録しながら）。 */
function recordRead(): number {
  const result = lab.call(PROTO_READ, { regs: { A: 1, D: BUF >> 8, E: BUF & 0xFF }, stackArgs: [1000] });
  expect(result.stopReason).toBe('halted');
  expect(de(result.state)).toBe(300);
  return result.steps;
}

describe('1d: 過去の位置からの Step / Run は、HostFS の I/O を出し直さない', () => {
  it('位置 0 まで戻って、Step と Run で最新まで進めても、デバイスは 1 度も呼ばれない', () => {
    recordRead();
    const { history } = lab.board;
    const latestMemory = lab.peek(BUF, 300);
    const commands = device.commands.length;
    const reads = device.dataReads;
    const ports = device.portsSeen.length;
    expect(history.length).toBeGreaterThan(300);

    history.seek(0);
    expect(lab.peek(BUF, 4)).toEqual([0, 0, 0, 0]); // メモリは巻き戻る
    for (let index = 0; index < 50; index++) {
      lab.board.step(); // 過去の位置の Step
    }
    runBatch(lab.board, { maxSteps: history.length - history.position }); // 過去の位置の Run

    expect(history.isAtLatest).toBe(true);
    expect(device.commands.length).toBe(commands);
    expect(device.dataReads).toBe(reads);
    expect(device.portsSeen.length).toBe(ports);
    expect(lab.peek(BUF, 300)).toEqual(latestMemory);
  });

  it('最新の位置に着いた後は、ふつうに実行する（そこで初めて HostFS が呼ばれる）', () => {
    recordRead();
    lab.board.history.seek(10);
    runBatch(lab.board, { maxSteps: 1_000_000 }); // 記録を当てて最新へ。最新は HALT なので、そこで止まる
    expect(device.commands.length).toBe(2);
    // 続けて、もう一度 READ（最新の位置からの、新しい実行）
    const again = lab.call(PROTO_READ, { regs: { A: 1, D: BUF >> 8, E: BUF & 0xFF }, stackArgs: [1000] });
    expect(de(again.state)).toBe(0); // ファイルの終わり
    expect(device.commands.length).toBe(3);
  });
});

describe('1d: 今の作りでは、過去の位置の入力で分岐し、HostFS に同じコマンドを出し直す（禁止すべき経路）', () => {
  it('READ の前の位置で UART に入力すると、先の記録を捨て、分岐した実行が READ をもう一度出す', () => {
    const steps = recordRead();
    const { history } = lab.board;
    expect(device.commands.length).toBe(2);

    history.seek(5); // 最初の READ のコマンドより前
    lab.board.uart.receive([0x41]); // 人の入力（UI と MCP は、入口でこれを断っている）
    expect(history.isAtLatest).toBe(true);
    expect(history.length).toBe(5); // 先の記録を捨てた

    runBatch(lab.board, { maxSteps: steps * 2 });
    // 分岐した実行が、READ を出し直した。HostFS は巻き戻らないので、ファイルの位置は終わりのまま。
    expect(device.commands.length).toBeGreaterThan(2);
    expect(device.commands[2]?.result).toBe(0);
    // 分岐の後のメモリは、最新の位置で読んだ中身と食い違う（今度は 0 バイトしか読めていない）
    expect(de(lab.board.cpu.getState())).toBe(0);
  });
});
