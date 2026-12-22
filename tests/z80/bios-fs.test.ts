// BIOS のファイルの関数（bios_fs_*）と、INIR / OTIR の転送を、Z80 で確かめる（docs/bios.md の 6 章・9 章。
// 要件 BSP-02〜BSP-04、FS-06、SYS-04、ERR-02、ERR-05、BOOT-02、BOOT-04）。
//
// OS のイメージの bios_fs_* を、OS が入力を待っている間に、テストから直接呼ぶ（docs/architecture.md の 6.1）。
// 相手は 2 つ: 本物の HostFS（lrexos モードのボード）と、答えを決められる試験用の HostFS（cpm モードのボード）。
import { HOST_FS_MAX_FILE_BYTES } from '@z80-lens/hostfs';
import { describe, expect, it } from 'vitest';
import { BUF, Bios, GUARD, O, RECORD, ScriptedHostFs, TYPE, errno, pattern, real, scripted } from './bios';
import { fileDigests } from './commands';
import { CALL_IX, HOSTFS_PORTS, LrexMachine, PROMPT, VersionOnlyHostFs, banner, lf } from './machine';

/** HostFS のコマンドの番号（docs/hostfs-protocol.md の 4.1）。 */
const CMD = { OPEN: 0x03, CLOSE: 0x04, READ: 0x05, WRITE: 0x06, STAT: 0x08, READDIR: 0x0E } as const;

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));

/** 本物の HostFS のファイルの中身。 */
function fileOf(machine: LrexMachine, path: string): Uint8Array {
  const result = machine.fs?.readFile(path);
  if (result?.ok !== true) {
    throw new Error(`readFile(${path}) failed: ${JSON.stringify(result)}`);
  }
  return result.value;
}

/** 本物の HostFS に、ホストの側からファイルを置く。 */
function putFile(machine: LrexMachine, path: string, data: Uint8Array): void {
  const result = machine.fs?.writeFile(path, data);
  if (result?.ok !== true) {
    throw new Error(`writeFile(${path}) failed: ${JSON.stringify(result)}`);
  }
}

describe('転送の長さ（docs/bios.md の 6.5、9 章。要件 BSP-03、SYS-04）', () => {
  it.each([1, 255, 256, 257, 512, 32767])('%i バイトを書いて、読み戻す（256 B ずつ。B = 0 の 256 を含む）', (length) => {
    const { machine, bios } = real();
    const data = pattern(length, 1);
    machine.poke(BUF, data);
    machine.poke(BUF + length, [GUARD, GUARD, GUARD, GUARD]);

    const writer = bios.open('/f', O.WRITE | O.CREATE);
    expect(writer).toBeGreaterThanOrEqual(0);
    expect(bios.write(writer, length)).toBe(length);
    expect(bios.close(writer)).toBe(0);
    expect(fileOf(machine, '/f')).toEqual(data);

    machine.poke(BUF, new Array<number>(length).fill(GUARD));
    const reader = bios.open('/f', O.READ);
    expect(bios.read(reader, length)).toBe(length);
    expect(machine.peek(BUF, length)).toEqual([...data]);
    // 求めた長さの後ろは書かない
    expect(machine.peek(BUF + length, 4)).toEqual([GUARD, GUARD, GUARD, GUARD]);
    // 次は、ファイルの終わり
    expect(bios.read(reader, 1)).toBe(0);
    expect(bios.close(reader)).toBe(0);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('長さ 0 は、HostFS に何も送らずに 0 を返す（ハンドルの検査も行われない）', () => {
    const { device, bios } = scripted();
    const before = device.accesses;
    expect(bios.read(15, 0)).toBe(0);
    expect(bios.write(15, 0)).toBe(0);
    expect(device.accesses).toBe(before);
    // 本物の HostFS でも: 開いていないハンドルでも 0。1 バイトなら EBADF
    const other = real();
    expect(other.bios.read(15, 0)).toBe(0);
    expect(other.bios.read(15, 1)).toBe(-errno('EBADF'));
  });

  it('32,768 バイトは、何も送らずに EINVAL（戻り値が 16 ビットの符号付きのため）', () => {
    const { device, bios } = scripted();
    const before = device.accesses;
    expect(bios.read(0, 32768)).toBe(-errno('EINVAL'));
    expect(bios.write(0, 32768)).toBe(-errno('EINVAL'));
    expect(bios.read(0, 0xFFFF)).toBe(-errno('EINVAL'));
    expect(device.accesses).toBe(before);
  });

  it('短い READ はファイルの終わり: 300 バイトのファイルを 512 バイトで読むと 300、次は 0', () => {
    const { machine, bios } = real();
    const data = pattern(300, 2);
    putFile(machine, '/f', data);
    machine.poke(BUF, new Array<number>(512).fill(GUARD));
    const handle = bios.open('/f', O.READ);
    expect(bios.read(handle, 512)).toBe(300);
    expect(machine.peek(BUF, 300)).toEqual([...data]);
    expect(machine.peek(BUF + 300, 212)).toEqual(new Array<number>(212).fill(GUARD));
    expect(bios.read(handle, 512)).toBe(0);
    expect(bios.close(handle)).toBe(0);
  });

  it('ちょうど 256 バイトのファイル: 512 バイトで読むと 256（2 回目の READ が終わりを返す）', () => {
    const { device, bios } = scripted();
    device.replies.push({ handle: 0 }, { data: [...pattern(256)] }, { length: 0 });
    expect(bios.open('/f', O.READ)).toBe(0);
    expect(bios.read(0, 512)).toBe(256);
    const reads = device.operations().filter((record) => record.command === CMD.READ);
    expect(reads.map((record) => record.length)).toEqual([256, 256]);
    // 終わり（LENGTH 0）では、DATA を読まない
    expect(device.dataReads).toBe(256);
  });
});

describe('分けた転送の途中の失敗（docs/bios.md の BD-07。要件 FS-06）', () => {
  it.each([255, 256, 257])('1 ファイルの上限まで %i バイトのとき、512 バイトを書くと書けた分を返し、次は ENOSPC', (room) => {
    const { machine, bios } = real();
    const prefix = new Uint8Array(HOST_FS_MAX_FILE_BYTES - room);
    putFile(machine, '/big', prefix);
    const data = pattern(512, 3);
    machine.poke(BUF, data);
    const handle = bios.open('/big', O.WRITE | O.APPEND);
    expect(bios.write(handle, 512)).toBe(room);
    expect(bios.write(handle, 1)).toBe(-errno('ENOSPC'));
    expect(bios.close(handle)).toBe(0);
    const file = fileOf(machine, '/big');
    expect(file.length).toBe(HOST_FS_MAX_FILE_BYTES);
    expect(file.subarray(prefix.length)).toEqual(data.subarray(0, room));
  });

  it.each([255, 256, 257])('FS の空きが %i バイトのとき、512 バイトを書くと書けた分を返し、次は ENOSPC。ほかのファイルは変わらない（要件 TST-02 の 3）', (free) => {
    const { machine, bios } = real();
    const fs = machine.fs;
    if (fs === undefined) {
      throw new Error('no HostFS');
    }
    for (let index = 0; index < 4; index++) {
      const size = HOST_FS_MAX_FILE_BYTES - (index === 3 ? free : 0);
      putFile(machine, `/fill${index}`, pattern(size, index + 1));
    }
    const others = fileDigests(fs);
    const data = pattern(512, 3);
    machine.poke(BUF, data);
    const handle = bios.open('/new', O.WRITE | O.CREATE);
    expect(bios.write(handle, 512)).toBe(free);
    expect(bios.write(handle, 1)).toBe(-errno('ENOSPC'));
    expect(bios.close(handle)).toBe(0);
    expect(fileOf(machine, '/new')).toEqual(data.subarray(0, free));
    expect(fileDigests(fs, ['/new'])).toEqual(others);
  });

  it('READ の 2 回目が失敗したら、1 回目の分を返す。1 回目で失敗したらエラー', () => {
    const { device, bios } = scripted();
    device.replies.push({ data: [...pattern(256)] }, { status: 0x01, error: errno('EBADF') });
    expect(bios.read(0, 300)).toBe(256);
    device.replies.push({ status: 0x01, error: errno('EBADF') });
    expect(bios.read(0, 300)).toBe(-errno('EBADF'));
  });

  it('READ も WRITE も、求めた分より短い答えで止め、残りのコマンドを送らない（6.5）', () => {
    const { device, bios } = scripted();
    device.replies.push({ data: [...pattern(256)] }, { data: [...pattern(100)] }, { data: [...pattern(200)] });
    expect(bios.read(0, 700)).toBe(356);
    expect(device.operations().map((record) => record.length)).toEqual([256, 256]);
    device.replies.splice(0);
    device.replies.push({ length: 256 }, { length: 255 }, { length: 200 });
    expect(bios.write(0, 700)).toBe(511);
    expect(device.operations().slice(2).map((record) => record.length)).toEqual([256, 256]);
  });

  it('範囲の外の答え（EIO）も、それまでの合計が 1 以上なら合計を返す', () => {
    const { device, bios } = scripted();
    device.replies.push({ data: [...pattern(256)] }, { length: 45 }); // 2 回目は 44 を求めたのに 45
    expect(bios.read(0, 300)).toBe(256);
    device.replies.push({ length: 256 }, { length: 0 }); // WRITE の 2 回目が 0
    expect(bios.write(0, 300)).toBe(256);
  });
});

describe('エラーの変換（docs/bios.md の 6.4。要件 ERR-02）', () => {
  it('本物の HostFS のエラーが、負のエラー番号になる', () => {
    const { machine, bios } = real();
    putFile(machine, '/f', pattern(10));
    expect(bios.open('/missing', O.READ)).toBe(-errno('ENOENT'));
    expect(bios.open('/f/x', O.READ)).toBe(-errno('ENOTDIR'));
    expect(bios.open('/', O.READ)).toBe(-errno('EISDIR'));
    expect(bios.open('/f', 0)).toBe(-errno('EINVAL'));
    expect(bios.open('/dev/x', O.WRITE | O.CREATE)).toBe(-errno('EINVAL')); // 予約のディレクトリ
    expect(bios.open(`/${'a'.repeat(64)}`, O.READ)).toBe(-errno('ENAMETOOLONG'));
    expect(bios.mkdir('/d')).toBe(0);
    expect(bios.mkdir('/d')).toBe(-errno('EEXIST'));
    expect(bios.unlink('/d')).toBe(-errno('EISDIR'));
    expect(bios.close(15)).toBe(-errno('EBADF'));
    expect(bios.readdir(15).value).toBe(-errno('EBADF'));
    expect(bios.closedir(15)).toBe(-errno('EBADF'));
    // 読むために開いているファイルは、書くために開けず、消せない（要件 FS-09）
    const reader = bios.open('/f', O.READ);
    expect(bios.open('/f', O.WRITE)).toBe(-errno('EBUSY'));
    expect(bios.unlink('/f')).toBe(-errno('EBUSY'));
    expect(bios.close(reader)).toBe(0);
    expect(bios.unlink('/f')).toBe(0);
    expect(bios.stat('/f').value).toBe(-errno('ENOENT'));
  });

  it('ハンドルが 16 個とも使用中なら EMFILE。返るハンドルは、空いている最小の番号', () => {
    const { machine, bios } = real();
    putFile(machine, '/f', pattern(1));
    for (let handle = 0; handle < 16; handle++) {
      expect(bios.open('/f', O.READ)).toBe(handle);
    }
    expect(bios.open('/f', O.READ)).toBe(-errno('EMFILE'));
    expect(bios.opendir('/')).toBe(-errno('EMFILE'));
    expect(bios.close(5)).toBe(0);
    expect(bios.opendir('/')).toBe(5);
  });

  it.each([
    ['STATUS 0x01・ERROR 0x7F', { status: 0x01, error: 0x7F }, -0x7F],
    ['STATUS 0x01・ERROR 0x00', { status: 0x01, error: 0x00 }, -5],
    ['STATUS 0x01・ERROR 0x80（PROTOCOL）', { status: 0x01, error: 0x80 }, -5],
    ['STATUS 0x01・ERROR 0x81（BAD_COMMAND）', { status: 0x01, error: 0x81 }, -5],
    ['STATUS 0x01・ERROR 0xFF', { status: 0x01, error: 0xFF }, -5],
    ['STATUS 0x02', { status: 0x02, error: 0x02 }, -5],
    ['STATUS 0xFF', { status: 0xFF, error: 0x02 }, -5],
  ])('%s', (_name, reply, expected) => {
    const { device, bios } = scripted();
    device.replies.push(reply);
    expect(bios.close(0)).toBe(expected);
  });
});

describe('返った値の検査（docs/bios.md の 6.4。HostFS の不具合で OS のメモリを壊さない）', () => {
  it('OPEN・OPENDIR: HANDLE が 16 以上なら EIO。15 は受ける', () => {
    const { device, bios } = scripted();
    device.replies.push({ handle: 16 }, { handle: 0xFF }, { handle: 15 }, { handle: 16 });
    expect(bios.open('/f', O.READ)).toBe(-errno('EIO'));
    expect(bios.open('/f', O.READ)).toBe(-errno('EIO'));
    expect(bios.open('/f', O.READ)).toBe(15);
    expect(bios.opendir('/')).toBe(-errno('EIO'));
  });

  it('READ: 返った長さが求めた長さより長ければ EIO で、DATA を読まない', () => {
    const { machine, device, bios } = scripted();
    machine.poke(BUF, new Array<number>(16).fill(GUARD));
    device.replies.push({ data: [...pattern(11)] });
    expect(bios.read(0, 10)).toBe(-errno('EIO'));
    expect(device.dataReads).toBe(0);
    expect(machine.peek(BUF, 16)).toEqual(new Array<number>(16).fill(GUARD));
  });

  it('WRITE: 受け取られた長さが 0 か、送った長さより長ければ EIO', () => {
    const { device, bios } = scripted();
    device.replies.push({ length: 0 }, { length: 11 }, { length: 10 });
    expect(bios.write(0, 10)).toBe(-errno('EIO'));
    expect(bios.write(0, 10)).toBe(-errno('EIO'));
    expect(bios.write(0, 10)).toBe(10);
    expect(device.dataReads).toBe(0);
  });

  it.each([
    ['長さが 4', { length: 4, data: [1, 0, 0, 0] }],
    ['長さが 6', { length: 6, data: [1, 0, 0, 0, 0, 0] }],
    ['長さが 0', { length: 0 }],
  ])('STAT: %s なら EIO で、DATA を読まず、*st を変えない', (_name, reply) => {
    const { device, bios } = scripted();
    device.replies.push(reply);
    const result = bios.stat('/f');
    expect(result.value).toBe(-errno('EIO'));
    expect(device.dataReads).toBe(0);
    expect(result.bytes).toEqual([GUARD, GUARD, GUARD, GUARD, GUARD]);
  });

  it.each([0, 3, 0xFF])('STAT: 種類が %i なら EIO で、*st を変えない', (type) => {
    const { device, bios } = scripted();
    device.replies.push({ data: [type, 1, 2, 3, 4] });
    const result = bios.stat('/f');
    expect(result.value).toBe(-errno('EIO'));
    expect(result.bytes).toEqual([GUARD, GUARD, GUARD, GUARD, GUARD]);
  });

  it('STAT: 成功すれば、種類と大きさ（リトルエンディアン）を *st に入れる', () => {
    const { device, bios } = scripted();
    device.replies.push({ data: [2, 0x78, 0x56, 0x34, 0x12] });
    expect(bios.stat('/f')).toEqual({ value: 0, bytes: [2, 0x78, 0x56, 0x34, 0x12] });
  });

  it.each([
    ['5（名前が無い）', 5],
    ['69（名前が 64 バイト）', 69],
    ['256', 256],
  ])('READDIR: 長さが %s なら EIO で、DATA を読まず、*ent を変えない', (_name, length) => {
    const { machine, device, bios } = scripted();
    device.replies.push({ length, data: new Array<number>(length).fill(0x41) });
    const result = bios.readdir(0);
    expect(result.value).toBe(-errno('EIO'));
    expect(device.dataReads).toBe(0);
    expect(machine.peek(RECORD, 69 + 4)).toEqual(new Array<number>(73).fill(GUARD));
  });

  it('READDIR: 種類が 3 なら EIO で、名前を読まず、*ent を変えない', () => {
    const { machine, device, bios } = scripted();
    device.replies.push({ data: [3, 0, 0, 0, 0, ...ascii('name')] });
    expect(bios.readdir(0).value).toBe(-errno('EIO'));
    expect(device.dataReads).toBe(5); // 記録の先頭（5 B）だけ
    expect(machine.peek(RECORD, 73)).toEqual(new Array<number>(73).fill(GUARD));
  });

  it('READDIR: 長さ 0 は一覧の終わり。DATA を読まず、種類も見ず、*ent を変えない', () => {
    const { machine, device, bios } = scripted();
    device.replies.push({ length: 0, data: [3] });
    expect(bios.readdir(0).value).toBe(0);
    expect(device.dataReads).toBe(0);
    expect(machine.peek(RECORD, 73)).toEqual(new Array<number>(73).fill(GUARD));
  });

  it('READDIR: 名前が 1 バイトと 63 バイトの記録を受け、名前を NUL で終える。ent の後ろは書かない', () => {
    const { machine, device, bios } = scripted();
    device.replies.push({ data: [1, 0x10, 0, 0, 0, ...ascii('x')] });
    const one = bios.readdir(0);
    expect(one.value).toBe(1);
    expect(one.name).toBe('x');
    expect(one.bytes.slice(0, 7)).toEqual([1, 0x10, 0, 0, 0, 0x78, 0]);
    device.replies.push({ data: [2, 0, 0, 0, 0, ...ascii('n'.repeat(63))] });
    const long = bios.readdir(0);
    expect(long.value).toBe(1);
    expect(long.name).toBe('n'.repeat(63));
    expect(long.bytes[5 + 63]).toBe(0);
    expect(machine.peek(RECORD + 69, 4)).toEqual([GUARD, GUARD, GUARD, GUARD]);
  });
});

describe('レジスタの書き忘れ（docs/bios.md の 6.3、9 章）', () => {
  it('各コマンドは、使うレジスタを毎回すべて書く（古い値が残っていても正しく送る）', () => {
    const { machine, device, bios } = scripted();
    device.poison();
    device.replies.push({ handle: 3 });
    expect(bios.open('/dir/f', O.READ | O.WRITE)).toBe(3);
    device.poison();
    device.replies.push({ data: [...pattern(256)] }, { data: [...pattern(44)] });
    expect(bios.read(3, 300)).toBe(300);
    device.poison();
    machine.poke(BUF, pattern(10, 5));
    device.replies.push({ length: 10 });
    expect(bios.write(3, 10)).toBe(10);
    device.poison();
    device.replies.push({ data: [1, 0, 0, 0, 0] });
    expect(bios.stat('/s').value).toBe(0);
    device.poison();
    expect(bios.close(3)).toBe(0);

    expect(device.operations()).toEqual([
      { command: CMD.OPEN, handle: 0xAA, length: 6, argument: [O.READ | O.WRITE, 0, 0, 0], input: ascii('/dir/f') },
      { command: CMD.READ, handle: 3, length: 256, argument: [0xCC, 0xCC, 0xCC, 0xCC], input: [] },
      { command: CMD.READ, handle: 3, length: 44, argument: [0xCC, 0xCC, 0xCC, 0xCC], input: [] },
      { command: CMD.WRITE, handle: 3, length: 10, argument: [0xCC, 0xCC, 0xCC, 0xCC], input: [...pattern(10, 5)] },
      { command: CMD.STAT, handle: 0xAA, length: 2, argument: [0xCC, 0xCC, 0xCC, 0xCC], input: ascii('/s') },
      { command: CMD.CLOSE, handle: 3, length: 0xBBBB, argument: [0xCC, 0xCC, 0xCC, 0xCC], input: [] },
    ]);
  });

  it('本物の HostFS で、前のコマンドの値が残っても続けて動く（OPEN の後の OPEN、READ の後の STAT）', () => {
    const { machine, bios } = real();
    putFile(machine, '/a', pattern(300, 7));
    putFile(machine, '/b', pattern(5, 8));
    const a = bios.open('/a', O.READ);
    const b = bios.open('/b', O.READ);
    expect([a, b]).toEqual([0, 1]);
    expect(bios.read(a, 512)).toBe(300);
    expect(bios.stat('/b')).toEqual({ value: 0, bytes: [TYPE.FILE, 5, 0, 0, 0] });
    expect(bios.read(b, 512)).toBe(5);
    expect(machine.peek(BUF, 5)).toEqual([...pattern(5, 8)]);
  });
});

describe('stat・opendir・readdir（docs/bios.md の 6.3。本物の HostFS）', () => {
  it('ルートはディレクトリ。ファイルは種類と大きさ。無ければ ENOENT で *st を変えない', () => {
    const { machine, bios } = real();
    putFile(machine, '/f', pattern(70000));
    expect(bios.stat('/')).toEqual({ value: 0, bytes: [TYPE.DIR, 0, 0, 0, 0] });
    expect(bios.stat('/dev')).toEqual({ value: 0, bytes: [TYPE.DIR, 0, 0, 0, 0] });
    expect(bios.stat('/f')).toEqual({ value: 0, bytes: [TYPE.FILE, 0x70, 0x11, 0x01, 0x00] });
    expect(bios.stat('/none')).toEqual({ value: -errno('ENOENT'), bytes: [GUARD, GUARD, GUARD, GUARD, GUARD] });
  });

  it('一覧は名前のバイト順。終わりの後も 0 を返し、*ent を変えない', () => {
    const { machine, bios } = real();
    putFile(machine, '/zeta', pattern(3));
    putFile(machine, `/${'m'.repeat(63)}`, pattern(1));
    expect(bios.mkdir('/alpha')).toBe(0);
    putFile(machine, '/\u3042', pattern(2)); // 名前は UTF-8 の 3 バイト
    const handle = bios.opendir('/');
    expect(handle).toBe(0);
    const names: string[] = [];
    for (;;) {
      const entry = bios.readdir(handle);
      if (entry.value === 0) {
        expect(entry.bytes).toEqual(new Array<number>(69).fill(GUARD));
        break;
      }
      expect(entry.value).toBe(1);
      names.push(`${entry.bytes[0]}:${entry.name}`);
    }
    expect(names).toEqual(['2:alpha', '2:dev', `1:${'m'.repeat(63)}`, '1:zeta', '1:\u3042']);
    expect(bios.readdir(handle).value).toBe(0);
    expect(bios.closedir(handle)).toBe(0);
    expect(bios.opendir('/zeta')).toBe(-errno('ENOTDIR'));
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('予約のディレクトリ /dev は空で、中に作れない', () => {
    const { bios } = real();
    const handle = bios.opendir('/dev');
    expect(bios.readdir(handle).value).toBe(0);
    expect(bios.closedir(handle)).toBe(0);
    expect(bios.mkdir('/dev/x')).toBe(-errno('EINVAL'));
  });
});

describe('パスの長さ（docs/bios.md の 6.1。HostFS の入力のバッファを超えない守り）', () => {
  it('長さ 0 は EINVAL、128 バイト以上は ENAMETOOLONG で、HostFS に何も送らない', () => {
    const { device, bios } = scripted();
    const before = device.accesses;
    expect(bios.open('', O.READ)).toBe(-errno('EINVAL'));
    expect(bios.stat('').value).toBe(-errno('EINVAL'));
    expect(bios.unlink(`/${'a'.repeat(127)}`)).toBe(-errno('ENAMETOOLONG'));
    expect(bios.mkdir(`/${'a'.repeat(300)}`)).toBe(-errno('ENAMETOOLONG'));
    expect(bios.opendir(`/${'a'.repeat(127)}`)).toBe(-errno('ENAMETOOLONG'));
    expect(device.accesses).toBe(before);
  });

  it('127 バイトのパスは送る（形の検査は HostFS が行う）', () => {
    const { machine, bios } = real();
    const parent = `/${'a'.repeat(63)}`;
    const path = `${parent}/${'b'.repeat(62)}`;
    expect(path.length).toBe(127);
    expect(bios.mkdir(parent)).toBe(0);
    const handle = bios.open(path, O.WRITE | O.CREATE);
    expect(handle).toBe(0);
    expect(bios.close(handle)).toBe(0);
    expect(fileOf(machine, path)).toEqual(new Uint8Array(0));
  });
});

describe('接続していないとき（docs/bios.md の 6.1。要件 BOOT-02）', () => {
  it('版が合わなければ、どの操作もポートに触らずに EIO（長さの誤りより先）', () => {
    const { device, bios } = scripted(2);
    const before = device.accesses;
    expect(bios.open('/f', O.READ)).toBe(-errno('EIO'));
    expect(bios.open('', O.READ)).toBe(-errno('EIO'));
    expect(bios.close(0)).toBe(-errno('EIO'));
    expect(bios.read(0, 10)).toBe(-errno('EIO'));
    expect(bios.read(0, 0)).toBe(-errno('EIO'));
    expect(bios.write(0, 32768)).toBe(-errno('EIO'));
    expect(bios.stat('/').value).toBe(-errno('EIO'));
    expect(bios.unlink('/f')).toBe(-errno('EIO'));
    expect(bios.mkdir('/d')).toBe(-errno('EIO'));
    expect(bios.opendir('/')).toBe(-errno('EIO'));
    expect(bios.readdir(0).value).toBe(-errno('EIO'));
    expect(bios.closedir(0)).toBe(-errno('EIO'));
    expect(device.accesses).toBe(before);
  });

  it('HostFS が無いボードでも、同じく EIO', () => {
    const bios = new Bios(new LrexMachine({ hostFs: 'none' }));
    expect(bios.open('/f', O.READ)).toBe(-errno('EIO'));
    expect(bios.stat('/').value).toBe(-errno('EIO'));
  });
});

describe('実装しない操作（docs/bios.md の BD-08。要件 BSP-02）', () => {
  it('seek・rename・rmdir は ENOSYS で、HostFS に何も送らない（接続していても、いなくても）', () => {
    for (const version of [1, 2]) {
      const { device, bios } = scripted(version);
      const before = device.accesses;
      expect(bios.seek(0, 0x12345678)).toBe(-errno('ENOSYS'));
      expect(bios.rename('/a', '/b')).toBe(-errno('ENOSYS'));
      expect(bios.rmdir('/d')).toBe(-errno('ENOSYS'));
      expect(device.accesses).toBe(before);
    }
  });
});

describe('接続と reboot（docs/bios.md の 6.2、BD-05。要件 BOOT-04）', () => {
  it('転送の途中（入力のバッファに残りがある）で reboot しても接続でき、開いていたハンドルは閉じる', () => {
    const { machine, bios } = real();
    putFile(machine, '/f', pattern(10));
    expect(bios.open('/f', O.READ)).toBe(0);
    expect(machine.fs?.handles()).toHaveLength(1);
    // OTIR の途中で止まったのと同じ: 入力のバッファに 3 バイトが残る
    for (const value of [0x2F, 0x61, 0x62]) {
      machine.board.io.write(0x42, value);
    }
    expect(lf(machine.line('reboot'))).toBe(`reboot\n${banner('HostFS (protocol 1)')}`);
    expect(machine.fs?.handles()).toEqual([]);
    expect(bios.open('/f', O.READ)).toBe(0);
  });

  it.each([
    ['RESET が失敗する', new VersionOnlyHostFs(1, 0x01), 0],
    ['GET_VERSION が失敗する（ARGUMENT に 1 が残っていても使わない）', new VersionOnlyHostFs(1, 0x02), 0],
    ['版が 0', new VersionOnlyHostFs(0), 0],
    ['版が 2', new VersionOnlyHostFs(2), 2],
    ['版の上のバイトだけが違う', new VersionOnlyHostFs(0x0201), 0x0201],
  ])('bios_fs_connect: %s なら EIO と版を返し、ファイルの操作も EIO のまま（6.2 の 2〜4）', (_, device, version) => {
    const machine = new LrexMachine({ devices: [[HOSTFS_PORTS, device]] });
    const bios = new Bios(machine);
    expect(lf(machine.boot.text)).toBe(banner(version === 0 ? 'none (HostFS not found)' : `none (HostFS protocol ${version} not supported)`));
    expect(bios.connect()).toEqual({ value: -errno('EIO'), version });
    expect(bios.stat('/').value).toBe(-errno('EIO'));
  });

  it('bios_fs_connect: 接続できた後のつなぎ直しが失敗したら、ファイルの操作は、何も送らずに EIO', () => {
    const device = new VersionOnlyHostFs(1);
    const bios = new Bios(new LrexMachine({ devices: [[HOSTFS_PORTS, device]] }));
    expect(bios.connect()).toEqual({ value: 0, version: 1 });
    for (const failing of [0x01, 0x02]) {
      device.failing = undefined;
      expect(bios.connect()).toEqual({ value: 0, version: 1 });
      device.failing = failing;
      expect(bios.connect()).toEqual({ value: -errno('EIO'), version: 0 });
      const sent = device.commands.length;
      expect(bios.stat('/').value).toBe(-errno('EIO'));
      expect(device.commands.length).toBe(sent);
    }
  });

  it('bios_fs_connect: HostFS が無いボードでは、EIO と 0 を返す', () => {
    expect(new Bios(new LrexMachine({ hostFs: 'none' })).connect()).toEqual({ value: -errno('EIO'), version: 0 });
  });

  it('bios_fs_connect を呼び直すと、版 1 を返して接続し直す（すべてのハンドルを閉じる）', () => {
    const { machine, bios } = real();
    putFile(machine, '/f', pattern(10));
    bios.open('/f', O.READ);
    expect(bios.connect()).toEqual({ value: 0, version: 1 });
    expect(machine.fs?.handles()).toEqual([]);
    expect(machine.line('echo ok')).toBe(`echo ok\nok\n${PROMPT}`);
  });
});

describe('hostfs_xfer.s を直接呼ぶ（docs/bios.md の 6.5・7 章）', () => {
  it.each(['_hostfs_data_in', '_hostfs_data_out'])('%s: 長さ 0・1・255・256 を、A に残っている値によらず、ちょうどその回数だけ運ぶ', (name) => {
    const spent = (a: number, length: number) => real().machine.call(name, { a, hl: BUF, de: length }).tStates;
    const one = spent(0, 1);
    for (const a of [0x00, 0xff]) {
      expect(spent(a, 0)).toBeLessThan(one); // INIR・OTIR を実行しない（実行すると 256 バイトを運ぶ）
      for (const length of [1, 255, 256]) {
        expect(spent(a, length)).toBe(one + 21 * (length - 1)); // くり返しは 1 バイト 21 T ステート
      }
    }
  });
});

describe('テストの土台そのもの（docs/architecture.md の 6.1）', () => {
  it('call: 呼ばれた側が IX を保たなければ、失敗にする（docs/abi-z80.md の 2.2）', () => {
    const { machine } = real();
    // _hostfs_data_in の入口を「LD IX,0; RET」に置き換える
    machine.board.memory.load(machine.symbol('_hostfs_data_in'), [0xDD, 0x21, 0x00, 0x00, 0xC9]);
    expect(() => machine.call('_hostfs_data_in')).toThrow(`IX 0x0000, not 0x${CALL_IX.toString(16).toUpperCase()}`);
  });

  it('call: スタックの引数を取り除く数が違えば、失敗にする', () => {
    const { machine } = real();
    // k_close は引数が HL だけ。スタックに 2 バイト余計に置くと、戻った SP が合わない
    expect(() => machine.call('_k_close', { hl: 9, stack: [[0, 0]] })).toThrow('check the arguments on the stack');
  });

  it('call: 上限の T ステートを越えて戻ったら、失敗にする', () => {
    const { machine } = real();
    expect(() => machine.call('_hostfs_data_in', {}, { limit: 1 })).toThrow('did not return within 1 T-states');
    // 1 命令で上限を越えて戻る（RET は 10 T）。戻っても失敗にする
    const ret = real().machine;
    ret.board.memory.load(ret.symbol('_hostfs_data_in'), [0xC9]);
    expect(() => ret.call('_hostfs_data_in', {}, { limit: 5 })).toThrow('did not return within 5 T-states (10)');
    // 上限の中なら通る（失敗した call は CPU を戻さないので、新しいボードで）
    expect(real().machine.call('_hostfs_data_in', {}, { limit: 1000 }).tStates).toBeLessThanOrEqual(1000);
  });

  it('call: コンソールへの出力は、許したときだけ通る', () => {
    const { machine } = real();
    machine.poke(BUF, ascii('ok\n'));
    expect(() => machine.call('_k_write', { hl: 1, de: BUF, stack: [[3, 0]] })).toThrow('wrote to the console');
  });

  it('試験用の HostFS: GET_VERSION の前に入力が残っていたら PROTOCOL（RESET は通る）', () => {
    const device = new ScriptedHostFs(7);
    device.write(0x42, 0x01);
    device.write(0x40, 0x02); // GET_VERSION
    expect([device.read(0x40), device.read(0x41)]).toEqual([0x01, 0x80]);
    expect([0x46, 0x47, 0x48, 0x49].map((port) => device.read(port))).toEqual([0, 0, 0, 0]); // ARGUMENT は変えない
    device.write(0x42, 0x01);
    device.write(0x40, 0x01); // RESET
    expect([device.read(0x40), device.read(0x41)]).toEqual([0x00, 0x00]);
    device.write(0x40, 0x02);
    expect([device.read(0x40), device.read(0x46)]).toEqual([0x00, 7]);
  });

  it('試験用の HostFS: 257 バイト目からは捨てて、次のコマンドを PROTOCOL にする（replies を使わない）', () => {
    const device = new ScriptedHostFs();
    /** LENGTH を置き、入力を送って、WRITE を書く（本物でも通る組み合わせ: LENGTH は 1〜256 で、入力の数と同じ）。 */
    const write = (count: number, length = count) => {
      device.write(0x44, length & 0xFF);
      device.write(0x45, length >> 8);
      for (let index = 0; index < count; index++) {
        device.write(0x42, index & 0xFF);
      }
      device.write(0x40, CMD.WRITE);
    };
    device.replies.push({ status: 0x00, length: 5 });
    write(256); // ちょうど 256 バイトは、あふれではない
    expect([device.read(0x40), device.read(0x44)]).toEqual([0x00, 5]);
    expect(device.commands.at(-1)?.input.length).toBe(256);
    device.replies.push({ status: 0x00, length: 9 });
    write(257, 256);
    expect([device.read(0x40), device.read(0x41), device.read(0x44)]).toEqual([0x01, 0x80, 0]);
    expect(device.replies.length).toBe(1);
    write(1); // 印は 1 回で消える
    expect([device.read(0x40), device.read(0x44)]).toEqual([0x00, 9]);
  });
});
