// 1c: INIR / OTIR による HostFS の転送（0・1・255・256・257 バイト、短い READ、EOF、上位アドレス、速度）。
// 1a の一部（sdcccall(1) の引数・戻り値・スタックの引数を呼ばれた側が取り除くこと）も、ここで確かめる。
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CMD_READ,
  CMD_WRITE,
  ERR_PROTOCOL,
  FakeHostFs,
  HOSTFS_PORTS,
  PORT_DATA,
  pattern,
} from './fake-hostfs';
import { Lab, de, loadIhx, readNoi } from './harness';

const symbols = readNoi('xfer.noi');
function addressOf(name: string): number {
  const address = symbols.get(name);
  if (address === undefined) {
    throw new Error(`${name} is not in xfer.noi`);
  }
  return address;
}
const DATA_IN = addressOf('_hostfs_data_in');
const DATA_OUT = addressOf('_hostfs_data_out');
const PROTO_READ = addressOf('_proto_read');
const PROTO_WRITE = addressOf('_proto_write');

const BUF = 0x3000;
const CLOCK_HZ = 4_000_000;

function signed16(value: number): number {
  return value >= 0x8000 ? value - 0x10000 : value;
}

let lab: Lab;
let device: FakeHostFs;

beforeEach(() => {
  lab = new Lab('cpm');
  lab.load(loadIhx('xfer.ihx'));
  device = new FakeHostFs();
  lab.attach(HOSTFS_PORTS, device);
});

/** DATA の転送バッファに `bytes` を用意する（READ を 1 回、Z80 を通さずに行う）。 */
function prepareTransfer(bytes: number[]): void {
  device.source = bytes;
  device.write(0x44, bytes.length & 0xFF);
  device.write(0x45, bytes.length >> 8);
  // 試作のデバイスの READ は 256 までなので、それより長いときは READ を使わずに直接置く。
  (device as unknown as { transfer: number[]; transferPosition: number }).transfer = bytes.slice();
  (device as unknown as { transfer: number[]; transferPosition: number }).transferPosition = 0;
  device.portsSeen.length = 0;
}

describe('1c: hostfs_data_in（INIR を 256 バイトずつ）', () => {
  it.each([0, 1, 255, 256, 257, 512, 1000])('%i バイト: 読んだ数がちょうど長さで、ポートはいつも 0x42', (length) => {
    const bytes = pattern(length, 3);
    prepareTransfer(bytes);
    lab.poke(BUF, new Array<number>(length + 4).fill(0xEE));

    const result = lab.call(DATA_IN, { regs: { H: BUF >> 8, L: BUF & 0xFF, D: length >> 8, E: length & 0xFF } });

    expect(result.stopReason).toBe('halted');
    expect(device.dataReads).toBe(length);
    expect(device.protocolViolations).toBe(0);
    expect(new Set(device.portsSeen)).toEqual(length === 0 ? new Set() : new Set([PORT_DATA]));
    expect(lab.peek(BUF, length)).toEqual(bytes);
    expect(lab.peek(BUF + length, 4)).toEqual([0xEE, 0xEE, 0xEE, 0xEE]); // 後ろを書かない
  });

  it('0 バイトでは INIR を 1 度も実行しない（B = 0 の 256 回にならない）', () => {
    prepareTransfer(pattern(300));
    const result = lab.call(DATA_IN, { regs: { H: BUF >> 8, L: BUF & 0xFF, D: 0, E: 0 } });
    expect(device.dataReads).toBe(0);
    expect(result.steps).toBeLessThan(10);
  });
});

describe('1c: hostfs_data_out（OTIR を 256 バイトずつ）', () => {
  it.each([0, 1, 255, 256, 257])('%i バイト: 書いた数がちょうど長さ', (length) => {
    const bytes = pattern(length, 5);
    lab.poke(BUF, bytes);
    lab.call(DATA_OUT, { regs: { H: BUF >> 8, L: BUF & 0xFF, D: length >> 8, E: length & 0xFF } });
    // 試作のデバイスは 256 で止める（それを越えたら規約違反）。257 は 1 + 256 に分かれて、同じ転送の中で越える。
    expect(device.dataWrites).toBe(length);
    expect(new Set(device.portsSeen)).toEqual(length === 0 ? new Set() : new Set([PORT_DATA]));
  });
});

describe('1c: ポートの選び方（B の変化・上位アドレス）', () => {
  it('CPU の層: INIR のどの回も、CPU が渡すポートは C（0x42）だけで、B の値は入らない', () => {
    prepareTransfer(pattern(3));
    // LD BC,0x0342 / LD HL,0x3000 / INIR / HALT
    lab.poke(0x2000, [0x01, 0x42, 0x03, 0x21, 0x00, 0x30, 0xED, 0xB2, 0x76]);
    lab.board.cpu.setState({ PC: 0x2000 });
    const ports: number[] = [];
    for (let index = 0; index < 5; index++) {
      for (const event of lab.board.step().ioEvents) {
        ports.push(event.port);
      }
    }
    expect(ports).toEqual([0x42, 0x42, 0x42]);
  });

  it('バスの層: 16bit のアドレスで読み書きしても、デバイスに届くのは下位 8bit', () => {
    prepareTransfer(pattern(2));
    lab.board.io.read(0x1242);
    lab.board.io.write(0xFF43, 0x07);
    expect(device.portsSeen).toEqual([0x42, 0x43]);
  });
});

describe('1c: READ の手順（実際の長さを見る・短い READ・EOF）', () => {
  function read(handle: number, length: number): { value: number; spCleaned: boolean; tStates: number } {
    const result = lab.call(PROTO_READ, {
      regs: { A: handle, D: BUF >> 8, E: BUF & 0xFF },
      stackArgs: [length],
    });
    expect(result.stopReason).toBe('halted');
    // sdcccall(1): 3 つ目の引数（スタック）は、呼ばれた側が取り除く。
    return { value: signed16(de(result.state)), spCleaned: result.state.SP === result.spBefore + 2, tStates: result.tStates };
  }

  it('300 バイトのファイルを 1000 バイト要求: 256 + 44 で止まり、2 回目は 0（EOF）', () => {
    device.source = pattern(300, 1);
    const first = read(3, 1000);
    expect(first.value).toBe(300);
    expect(first.spCleaned).toBe(true);
    expect(lab.peek(BUF, 300)).toEqual(device.source);
    expect(device.commands.map((log) => [log.command, log.handle, log.length, log.result])).toEqual([
      [CMD_READ, 3, 256, 256],
      [CMD_READ, 3, 256, 44],
    ]);
    expect(read(3, 1000).value).toBe(0);
    expect(device.protocolViolations).toBe(0);
  });

  it('ちょうど 512 バイト: 256・256 の後の READ が 0 を返して終わる', () => {
    device.source = pattern(512, 2);
    expect(read(1, 1000).value).toBe(512);
    expect(device.commands.map((log) => log.result)).toEqual([256, 256, 0]);
  });

  it('要求より長い長さをホストが返したら、DATA を読まずに誤り（-EIO）', () => {
    device.source = pattern(600);
    device.misbehave = 'too-long';
    expect(read(1, 100).value).toBe(-5);
    expect(device.dataReads).toBe(0);
  });

  it('STATUS の誤りは、ERROR の番号を負にして返す', () => {
    device.misbehave = 'error';
    expect(read(1, 10).value).toBe(-ERR_PROTOCOL);
  });
});

describe('1c: WRITE の手順（受け取った長さを見る）', () => {
  function write(length: number): number {
    const result = lab.call(PROTO_WRITE, {
      regs: { A: 2, D: BUF >> 8, E: BUF & 0xFF },
      stackArgs: [length],
    });
    expect(result.state.SP).toBe(result.spBefore + 2);
    return signed16(de(result.state));
  }

  it('257 バイト: 256 + 1 で書き、中身が一致する', () => {
    const bytes = pattern(257, 9);
    lab.poke(BUF, bytes);
    expect(write(257)).toBe(257);
    expect(device.written).toEqual(bytes);
    expect(device.commands.map((log) => [log.command, log.length, log.result])).toEqual([
      [CMD_WRITE, 256, 256],
      [CMD_WRITE, 1, 1],
    ]);
    expect(device.protocolViolations).toBe(0);
  });

  it('ホストが一部だけ受け取ったら（容量不足）、受け取った長さで止める', () => {
    lab.poke(BUF, pattern(400));
    device.capacityLeft = 100;
    expect(write(400)).toBe(100);
    expect(device.written).toEqual(pattern(100));
  });
});

describe('1c: 速度（4 MHz 換算。試作の手順で）', () => {
  it('16 KiB を読む: INIR だけの場合と、READ の手順を含む場合', () => {
    const size = 16 * 1024;
    prepareTransfer(pattern(size));
    const raw = lab.call(DATA_IN, { regs: { H: 0x4000 >> 8, L: 0, D: size >> 8, E: size & 0xFF } });

    lab = new Lab('cpm');
    lab.load(loadIhx('xfer.ihx'));
    device = new FakeHostFs();
    lab.attach(HOSTFS_PORTS, device);
    device.source = pattern(size);
    const proto = lab.call(PROTO_READ, { regs: { A: 1, D: 0x40, E: 0x00 }, stackArgs: [size] });
    expect(signed16(de(proto.state))).toBe(size);

    const rawRate = size / (raw.tStates / CLOCK_HZ);
    const protoRate = size / (proto.tStates / CLOCK_HZ);
    // 記録用に出す（docs の検証記録へ写す）。
    console.log(
      `[1c] 16 KiB: INIR only ${raw.tStates} T = ${((raw.tStates / CLOCK_HZ) * 1000).toFixed(2)} ms ` +
        `(${(rawRate / 1024).toFixed(1)} KiB/s), READ protocol ${proto.tStates} T = ` +
        `${((proto.tStates / CLOCK_HZ) * 1000).toFixed(2)} ms (${(protoRate / 1024).toFixed(1)} KiB/s)`,
    );
    // INIR は 1 バイト 21 T（各塊の最後は 16 T）。
    expect(raw.tStates).toBeGreaterThanOrEqual(size * 21 - 64 * 5);
    // 実測（Phase 0）: 手順の分は 1 回の READ（256 バイト）あたり約 840 T、全体で約 15.5% 増し。
    expect(proto.tStates).toBeLessThan(raw.tStates * 1.25);
  });
});
