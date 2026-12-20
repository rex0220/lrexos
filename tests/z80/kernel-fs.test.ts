// パスの解決・FD の表・`/dev`・ファイルの API（k_*）を、Z80 で確かめる（docs/syscall.md の 1.5・1.6・3 章・
// 4.1・4.3・4.4・9 章・10 章。要件 FS-01、FS-02、FS-04、SYS-05、SYS-06、DEV-01〜DEV-04、DEV-06、ERR-05、BOOT-02、
// EXE-06、TST-02 の 9）。
//
// OS のイメージの k_* と path_resolve を、OS が入力を待っている間に、テストから直接呼ぶ（docs/architecture.md の
// 6.1）。相手は、本物の HostFS（lrexos モード）、HostFS の無いボード、答えを決められる試験用の HostFS（cpm モード）。
// 細かな組み合わせは、ホストのテスト（tests/host/test_fs.c）が確かめる。ここでは、SDCC が作ったコードが同じに動くこと、
// 構造体の並び、本物の HostFS との組み合わせを確かめる。
import { describe, expect, it } from 'vitest';
import { BUF, GUARD, O, errno, pattern, scripted } from './bios';
import { Kernel, LRX_TYPE } from './kernel';
import { LrexMachine } from './machine';

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
const le32 = (value: number) => [value & 0xFF, (value >>> 8) & 0xFF, (value >>> 16) & 0xFF, (value >>> 24) & 0xFF];

/** 本物の HostFS の machine と、そのカーネル。 */
function kernel(options: ConstructorParameters<typeof LrexMachine>[0] = {}): { machine: LrexMachine; k: Kernel } {
  const machine = new LrexMachine(options);
  return { machine, k: new Kernel(machine) };
}

function putFile(machine: LrexMachine, path: string, data: Uint8Array): void {
  const result = machine.fs?.writeFile(path, data);
  if (result?.ok !== true) {
    throw new Error(`writeFile(${path}) failed: ${JSON.stringify(result)}`);
  }
}

function fileOf(machine: LrexMachine, path: string): Uint8Array {
  const result = machine.fs?.readFile(path);
  if (result?.ok !== true) {
    throw new Error(`readFile(${path}) failed: ${JSON.stringify(result)}`);
  }
  return result.value;
}

describe('パスの解決（docs/syscall.md の 1.5。要件 FS-01、FS-02）', () => {
  const a63 = 'a'.repeat(63);
  const cases: readonly (readonly [string, string, string | number])[] = [
    ['/', '', -errno('ENOENT')],
    ['/', '/', '/'],
    ['/', '/bin//ls/', '/bin/ls'],
    ['/', '/../..', '/'],
    ['/', '/a/./b/../c', '/a/c'],
    ['/home', 'a', '/home/a'],
    ['/home', '../a', '/a'],
    ['/home', '..', '/'],
    ['/', '/a\x01', -errno('EINVAL')],
    ['/', '/a\x7F', -errno('EINVAL')],
    ['/', 'bad\x01/../x', -errno('EINVAL')],
    ['/', `/${a63}`, `/${a63}`],
    ['/', `/${'a'.repeat(64)}`, -errno('ENAMETOOLONG')],
    ['/', `/${'a'.repeat(64)}/..`, -errno('ENAMETOOLONG')],
    ['/', `/${a63}/${'b'.repeat(62)}`, `/${a63}/${'b'.repeat(62)}`],
    ['/', `/${a63}/${'b'.repeat(63)}`, -errno('ENAMETOOLONG')],
    ['/', `/${a63}/${'b'.repeat(63)}/..`, -errno('ENAMETOOLONG')],
    // カレントディレクトリが 125 バイト: 1 バイトの名前で 127、2 バイトで 128
    [`/${a63}/${'b'.repeat(60)}`, 'c', `/${a63}/${'b'.repeat(60)}/c`],
    [`/${a63}/${'b'.repeat(60)}`, 'cd', -errno('ENAMETOOLONG')],
    [`/${a63}/${'b'.repeat(61)}`, 'c', -errno('ENAMETOOLONG')],
  ];
  it.each(cases)('cwd %j, path %j → %j', (cwd, path, expected) => {
    const { k } = kernel({ hostFs: 'none' });
    k.setCwd(cwd);
    const result = k.resolve(path);
    if (typeof expected === 'string') {
      expect(result.value).toBe(new TextEncoder().encode(expected).length);
      expect(result.path).toBe(expected);
    } else {
      expect(result.value).toBe(expected);
    }
    expect(k.cwd()).toBe(cwd);
  });

  it('UTF-8 として正しくないバイトは、そのまま通る（SC-20）', () => {
    const { k } = kernel({ hostFs: 'none' });
    expect(k.resolve(Uint8Array.from([0x2F, 0xFF, 0x2F, 0x2E, 0x2E, ...ascii('/dev/null')])).path).toBe('/dev/null');
    const raw = k.resolve(Uint8Array.from([0x2F, 0xFF]));
    expect(raw.value).toBe(2);
    expect(k.machine.peek(k.machine.symbol('_path_buf'), 3)).toEqual([0x2F, 0xFF, 0x00]);
  });
});

describe('FD（docs/syscall.md の 1.6。要件 SYS-05）', () => {
  it('起動の後、FD 1・2 は書くための tty、FD 0 は読むための tty。カレントディレクトリは /', () => {
    const { machine, k } = kernel();
    machine.poke(BUF, ascii('hi\n'));
    expect(k.write(1, 3)).toEqual({ value: 3, output: 'hi\r\n' });
    expect(k.write(2, 3)).toEqual({ value: 3, output: 'hi\r\n' });
    expect(k.write(0, 1).value).toBe(-errno('EBADF'));
    expect(k.read(1, 1)).toBe(-errno('EBADF'));
    expect(k.read(2, 1)).toBe(-errno('EBADF'));
    expect(k.cwd()).toBe('/');
  });

  it('FD 0 から、tty の 1 行を読む（エコーが出る。終わりの改行は LF）', () => {
    const { machine, k } = kernel();
    machine.board.uart.receive(ascii('abc\r'));
    machine.poke(BUF, new Array<number>(8).fill(GUARD));
    const result = machine.call('_k_read', { hl: 0, de: BUF, stack: [[8, 0]] }, { console: true });
    expect(result.value).toBe(4);
    expect(result.output).toBe('abc\r\n');
    expect(machine.peek(BUF, 5)).toEqual([...ascii('abc\n'), GUARD]);
  });

  it('空いている最小の番号を使い、8 個で EMFILE。FD の空きは、名前を探す前に確かめる', () => {
    const { machine, k } = kernel();
    for (let fd = 3; fd < 8; fd++) {
      expect(k.open('/dev/null', O.READ)).toBe(fd);
    }
    expect(k.open('/new', O.WRITE | O.CREATE)).toBe(-errno('EMFILE'));
    expect(machine.fs?.stat('/new').ok).toBe(false);
    expect(k.opendir('/dev')).toBe(-errno('EMFILE'));
    expect(k.open('/dev/null', 0)).toBe(-errno('EINVAL')); // フラグは EMFILE より先
    expect(k.close(4)).toBe(0);
    expect(k.open('/dev/tty', O.WRITE)).toBe(4);
    expect(k.close(0)).toBe(0);
    expect(k.open('/dev/null', O.READ)).toBe(0); // 0〜2 も閉じてよい。空いた番号を返す
  });

  it('SC-03: 番号が 8 以上・開いていない・種類が違う・向きが違うは、どれも EBADF', () => {
    const { k } = kernel();
    const dir = k.opendir('/');
    const writer = k.open('/dev/null', O.WRITE);
    expect([dir, writer]).toEqual([3, 4]);
    const EBADF = -errno('EBADF');
    expect(k.read(8, 1)).toBe(EBADF);
    expect(k.read(0xFFFF, 1)).toBe(EBADF);
    expect(k.close(0x100)).toBe(EBADF);
    expect(k.readdir(0x8003).value).toBe(EBADF);
    expect(k.read(5, 1)).toBe(EBADF);
    expect(k.closedir(6)).toBe(EBADF);
    expect(k.read(dir, 1)).toBe(EBADF);
    expect(k.close(dir)).toBe(EBADF);
    expect(k.readdir(writer).value).toBe(EBADF);
    expect(k.closedir(writer)).toBe(EBADF);
    expect(k.read(writer, 1)).toBe(EBADF);
    // 3.4: EBADF → 長さ（EINVAL）→ 長さ 0
    expect(k.read(99, 40000)).toBe(EBADF);
    expect(k.write(writer, 32768).value).toBe(-errno('EINVAL'));
    expect(k.write(writer, 32767).value).toBe(32767);
    expect(k.read(0, 0)).toBe(0); // 長さ 0 は、tty の入力を待たない（SC-04）
    expect(k.closedir(dir)).toBe(0);
    expect(k.close(writer)).toBe(0);
  });
});

describe('ファイルとディレクトリ（本物の HostFS）', () => {
  it('バイナリを書いて読み戻す（要件 FS-04）。lrx_stat_t は 5 バイト（種類、大きさのリトルエンディアン）', () => {
    const { machine, k } = kernel();
    const data = Uint8Array.from({ length: 512 }, (_, index) => index & 0xFF);
    machine.poke(BUF, data);
    expect(k.open('/bin.dat', O.WRITE | O.CREATE)).toBe(3);
    expect(k.write(3, 512)).toEqual({ value: 512, output: '' });
    expect(k.close(3)).toBe(0);
    expect(fileOf(machine, '/bin.dat')).toEqual(data);
    expect(k.stat('/bin.dat')).toEqual({ value: 0, bytes: [LRX_TYPE.FILE, ...le32(512)] });
    expect(machine.peek(0x0400 + 5, 1)).toEqual([GUARD]); // 5 バイトの後ろは書かない

    machine.poke(BUF, new Array<number>(600).fill(GUARD));
    expect(k.open('bin.dat', O.READ)).toBe(3);
    expect(k.read(3, 600)).toBe(512);
    expect(machine.peek(BUF, 513)).toEqual([...data, GUARD]);
    expect(k.read(3, 600)).toBe(0);
    expect(k.close(3)).toBe(0);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('lrx_dirent_t は 69 バイト（種類・大きさ・NUL で終わる名前）。一覧の終わりでは書かない', () => {
    const { machine, k } = kernel();
    expect(k.mkdir('/home')).toBe(0);
    expect(k.mkdir('/home')).toBe(-errno('EEXIST'));
    putFile(machine, '/home/b.txt', pattern(300));
    putFile(machine, '/home/a', pattern(1));
    expect(k.mkdir('/home/sub')).toBe(0);
    const fd = k.opendir('/home');
    expect(fd).toBe(3);
    const first = k.readdir(fd);
    expect(first.value).toBe(1);
    expect(first.bytes.slice(0, 7)).toEqual([LRX_TYPE.FILE, ...le32(1), 0x61, 0x00]);
    const second = k.readdir(fd);
    expect(second.name).toBe('b.txt');
    expect(second.bytes.slice(0, 5)).toEqual([LRX_TYPE.FILE, ...le32(300)]);
    const third = k.readdir(fd);
    expect(third.name).toBe('sub');
    expect(third.bytes.slice(0, 5)).toEqual([LRX_TYPE.DIR, ...le32(0)]);
    const end = k.readdir(fd);
    expect(end.value).toBe(0);
    expect(end.bytes).toEqual(new Array<number>(69).fill(GUARD));
    expect(k.closedir(fd)).toBe(0);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('相対パスは、カレントディレクトリから（cd は Step 4。ここではカレントディレクトリを直接置く）', () => {
    const { machine, k } = kernel();
    expect(k.mkdir('/home')).toBe(0);
    k.setCwd('/home');
    expect(k.open('./note', O.WRITE | O.CREATE)).toBe(3);
    expect(k.close(3)).toBe(0);
    expect(machine.fs?.stat('/home/note').ok).toBe(true);
    expect(k.stat('../home/note').value).toBe(0);
    expect(k.unlink('note')).toBe(0);
    expect(machine.fs?.stat('/home/note').ok).toBe(false);
  });

  it('HostFS のエラーは、そのまま返る', () => {
    const { machine, k } = kernel();
    putFile(machine, '/f', pattern(4));
    expect(k.open('/missing', O.READ)).toBe(-errno('ENOENT'));
    expect(k.open('/f/x', O.READ)).toBe(-errno('ENOTDIR'));
    expect(k.open('/', O.READ)).toBe(-errno('EISDIR'));
    expect(k.open('/f', O.READ)).toBe(3);
    expect(k.open('/f', O.WRITE)).toBe(-errno('EBUSY')); // 書き手は 1 つだけ（要件 FS-09）
    expect(k.unlink('/f')).toBe(-errno('EBUSY'));
    expect(k.close(3)).toBe(0);
    expect(k.unlink('/dev')).toBe(-errno('EISDIR')); // `/dev` は、カーネルの表（HostFS には渡らない）
    expect(k.stat('/devx').value).toBe(-errno('ENOENT')); // `/devx` は普通のパス
    expect(k.opendir('/f')).toBe(-errno('ENOTDIR'));
    expect(machine.fs?.handles()).toEqual([]);
  });
});

/** 4.1 の表（25 個のます）と、O_CREATE の付いた open。null は開けて FD 3。 */
const DEV_TABLE: readonly (readonly [string, number | null, number | null, number, number, number, number | null])[] = [
  //  パス           open(R)   open(W|C)   stat の種類/誤り   unlink     mkdir      opendir
  ['/dev', -21, -21, LRX_TYPE.DIR, -21, -17, null],
  ['/dev/tty', null, null, LRX_TYPE.DEV, -22, -17, -20],
  ['/dev/dip', null, -22, LRX_TYPE.DEV, -22, -17, -20],
  ['/dev/led', -22, null, LRX_TYPE.DEV, -22, -17, -20],
  ['/dev/null/x', -20, -20, -20, -20, -20, -20],
  ['/dev/foo', -2, -22, -2, -2, -22, -2],
  ['/dev/foo/x', -2, -2, -2, -2, -2, -2],
];

function checkDevTable(k: Kernel): void {
  for (const [path, open, create, stat, unlink, mkdir, opendir] of DEV_TABLE) {
    expect(k.open(path, O.READ), path).toBe(open ?? 3);
    if (open === null) {
      expect(k.close(3)).toBe(0);
    }
    expect(k.open(path, O.WRITE | O.CREATE), path).toBe(create ?? 3);
    if (create === null) {
      expect(k.close(3)).toBe(0);
    }
    const st = k.stat(path);
    if (stat > 0) {
      expect(st, path).toEqual({ value: 0, bytes: [stat, 0, 0, 0, 0] });
    } else {
      expect(st, path).toEqual({ value: stat, bytes: [GUARD, GUARD, GUARD, GUARD, GUARD] });
    }
    expect(k.unlink(path), path).toBe(unlink);
    expect(k.mkdir(path), path).toBe(mkdir);
    expect(k.opendir(path), path).toBe(opendir ?? 3);
    if (opendir === null) {
      expect(k.closedir(3)).toBe(0);
    }
  }
}

describe('`/dev`（docs/syscall.md の 4.1。SC-06、SC-07。要件 DEV-01、DEV-06、BOOT-02）', () => {
  it('エラーの値は errno.h と同じ', () => {
    expect([errno('ENOENT'), errno('EEXIST'), errno('ENOTDIR'), errno('EISDIR'), errno('EINVAL')]).toEqual([2, 17, 20, 21, 22]);
  });

  it('表のとおりに答え、HostFS に何も送らない（試験用の HostFS で、コマンドを数える）', () => {
    const { machine, device } = scripted();
    const k = new Kernel(machine);
    checkDevTable(k);
    expect(k.stat('/').value).toBe(0); // ルートの stat も、HostFS に聞かない
    expect(device.operations()).toEqual([]);
  });

  it('HostFS の無いボードでも同じに答える。HostFS に渡す操作は EIO', () => {
    const { k } = kernel({ hostFs: 'none' });
    checkDevTable(k);
    expect(k.stat('/')).toEqual({ value: 0, bytes: [LRX_TYPE.DIR, 0, 0, 0, 0] });
    expect(k.stat('/home/..')).toEqual({ value: 0, bytes: [LRX_TYPE.DIR, 0, 0, 0, 0] });
    expect(k.open('/f', O.READ)).toBe(-errno('EIO'));
    expect(k.opendir('/')).toBe(-errno('EIO'));
    expect(k.mkdir('/d')).toBe(-errno('EIO'));
    expect(k.stat('/f').value).toBe(-errno('EIO'));
  });

  it('一覧は dip・led・null・tty の順（種類はデバイス、大きさ 0）。2 つの FD が、それぞれ先頭から返す', () => {
    const { machine, k } = kernel();
    expect(k.opendir('/dev')).toBe(3);
    expect(k.opendir('/dev/')).toBe(4);
    const names: string[] = [];
    for (let i = 0; i < 4; i++) {
      const ent = k.readdir(3);
      expect(ent.value).toBe(1);
      expect(ent.bytes.slice(0, 5)).toEqual([LRX_TYPE.DEV, 0, 0, 0, 0]);
      names.push(ent.name);
    }
    expect(names).toEqual(['dip', 'led', 'null', 'tty']);
    expect(k.readdir(4).name).toBe('dip');
    const end = k.readdir(3);
    expect(end.value).toBe(0);
    expect(end.bytes).toEqual(new Array<number>(69).fill(GUARD));
    expect(k.readdir(3).value).toBe(0);
    expect(k.closedir(3)).toBe(0);
    expect(k.closedir(4)).toBe(0);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('/dev/null は、読むと EOF、書くと捨てて長さを返す', () => {
    const { k } = kernel();
    expect(k.open('/dev/null', O.READ | O.WRITE | O.CREATE | O.TRUNC | O.APPEND)).toBe(3);
    expect(k.read(3, 10)).toBe(0);
    expect(k.write(3, 10)).toEqual({ value: 10, output: '' });
    expect(k.close(3)).toBe(0);
  });
});

describe('/dev/led と /dev/dip（docs/syscall.md の 4.3・4.4、SC-13。要件 DEV-02、DEV-03、TST-02 の 9）', () => {
  const EINVAL = -errno('EINVAL');

  /** buf に text を置いて、fd に書く。 */
  function write(k: Kernel, fd: number, text: string): number {
    k.machine.poke(BUF, ascii(text));
    return k.write(fd, text.length).value;
  }

  const led = (machine: LrexMachine) => machine.board.leds.getState().value;

  it('行ごとに LED に出す。数は write に分かれてもよい。空の行は何もしない。先頭の 0 を許す', () => {
    const { machine, k } = kernel();
    expect(k.open('/dev/led', O.WRITE)).toBe(3);
    expect(write(k, 3, '7\n')).toBe(2);
    expect(led(machine)).toBe(7);
    expect(write(k, 3, '25')).toBe(2);
    expect(write(k, 3, '5')).toBe(1);
    expect(led(machine)).toBe(7);
    expect(write(k, 3, '\n')).toBe(1);
    expect(led(machine)).toBe(255);
    expect(write(k, 3, '\n\n')).toBe(2);
    expect(led(machine)).toBe(255);
    expect(write(k, 3, '007\n0\n')).toBe(6);
    expect(led(machine)).toBe(0);
    expect(write(k, 3, '1\n2\n')).toBe(4);
    expect(led(machine)).toBe(2);
    expect(k.close(3)).toBe(0);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('誤りの行（数字でない文字・256）は EINVAL で、LED を変えない。誤りの行より後は処理しない。続けて書ける', () => {
    const { machine, k } = kernel();
    expect(k.open('/dev/led', O.WRITE)).toBe(3);
    expect(write(k, 3, '9\n')).toBe(2);
    for (const line of ['256\n', '99999\n', 'x\n', '-1\n', ' 1\n', '1 \n', '1\r\n']) {
      expect(write(k, 3, line), line).toBe(EINVAL);
      expect(led(machine)).toBe(9);
    }
    // 誤りは、行を確定した write が返す
    expect(write(k, 3, '2')).toBe(1);
    expect(write(k, 3, '56')).toBe(2);
    expect(write(k, 3, '\n')).toBe(EINVAL);
    // 1 つの write の、誤りの行より前は出て、後は出ない。状態は初めに戻る
    expect(write(k, 3, '5\nx\n7\n')).toBe(EINVAL);
    expect(led(machine)).toBe(5);
    expect(write(k, 3, '7\n')).toBe(2);
    expect(led(machine)).toBe(7);
    expect(k.close(3)).toBe(0);
  });

  it('5・LF・x・LF・7・LF を、どこで分けても、最初の EINVAL で書くのをやめれば LED は 5（32 通り）', () => {
    const { machine, k } = kernel();
    const text = '5\nx\n7\n';
    for (let mask = 0; mask < 32; mask++) {
      expect(k.open('/dev/led', O.WRITE)).toBe(3);
      expect(write(k, 3, '99\n')).toBe(3);
      let from = 0;
      let result = 0;
      for (let end = 1; end <= 6 && result >= 0; end++) {
        if (end === 6 || ((mask >> (end - 1)) & 1) !== 0) {
          result = write(k, 3, text.slice(from, end));
          if (result >= 0) {
            expect(result).toBe(end - from);
          }
          from = end;
        }
      }
      expect(result, `mask ${mask}`).toBe(EINVAL);
      expect(led(machine), `mask ${mask}`).toBe(5);
      expect(k.close(3)).toBe(0);
      expect(led(machine)).toBe(5);
    }
  });

  it('close は書きかけの行を確定する。誤りの行なら EINVAL で、FD は空く', () => {
    const { machine, k } = kernel();
    expect(k.open('/dev/led', O.WRITE)).toBe(3);
    expect(write(k, 3, '42')).toBe(2);
    expect(led(machine)).toBe(0);
    expect(k.close(3)).toBe(0);
    expect(led(machine)).toBe(42);
    for (const rest of ['300', 'x', '25 ']) {
      expect(k.open('/dev/led', O.WRITE)).toBe(3);
      write(k, 3, rest);
      expect(k.close(3), rest).toBe(EINVAL);
      expect(led(machine)).toBe(42);
      expect(write(k, 3, '1\n')).toBe(-errno('EBADF'));
    }
  });

  it('/dev/dip は、最初の read で値を決め、10 進と LF を順に返す。長さ 0 では読まない。開き直すと読み直す', () => {
    const { machine, k } = kernel();
    const read = (fd: number, length: number) => {
      const value = k.read(fd, length);
      return { value, text: value > 0 ? String.fromCharCode(...machine.peek(BUF, value)) : '' };
    };
    for (const [value, text] of [[0, '0\n'], [9, '9\n'], [10, '10\n'], [105, '105\n'], [255, '255\n']] as const) {
      machine.board.dip.setValue(value);
      expect(k.open('/dev/dip', O.READ)).toBe(3);
      expect(read(3, 8)).toEqual({ value: text.length, text });
      expect(read(3, 8).value).toBe(0);
      expect(k.close(3)).toBe(0);
    }
    // 1 バイトずつ。途中でスイッチを変えても、残りは決めた値のもの
    machine.board.dip.setValue(123);
    expect(k.open('/dev/dip', O.READ)).toBe(3);
    expect(k.read(3, 0)).toBe(0); // 値を読まない
    machine.board.dip.setValue(234);
    expect(read(3, 1)).toEqual({ value: 1, text: '2' });
    machine.board.dip.setValue(1);
    expect(read(3, 1)).toEqual({ value: 1, text: '3' });
    expect(read(3, 1)).toEqual({ value: 1, text: '4' });
    expect(read(3, 1)).toEqual({ value: 1, text: '\n' });
    expect(read(3, 1).value).toBe(0);
    expect(k.close(3)).toBe(0);
    expect(k.open('/dev/dip', O.READ)).toBe(3);
    expect(read(3, 8)).toEqual({ value: 2, text: '1\n' });
    expect(k.close(3)).toBe(0);
  });
});

describe('SC-17: close と closedir は、下の層のエラーでも FD を空ける（試験用の HostFS）', () => {
  it('CLOSE が EIO・EBADF、CLOSEDIR が EIO', () => {
    const { machine, device } = scripted();
    const k = new Kernel(machine);
    device.replies.push({ handle: 5 });
    expect(k.open('/f', O.READ)).toBe(3);
    device.replies.push({ status: 0x01, error: errno('EIO') });
    expect(k.close(3)).toBe(-errno('EIO'));
    expect(k.close(3)).toBe(-errno('EBADF')); // FD はもう空き
    device.replies.push({ handle: 6 });
    expect(k.open('/g', O.WRITE)).toBe(3);
    device.replies.push({ status: 0x01, error: errno('EBADF') });
    expect(k.close(3)).toBe(-errno('EBADF'));
    device.replies.push({ handle: 7 });
    expect(k.opendir('/')).toBe(3);
    device.replies.push({ status: 0x01, error: errno('EIO') });
    expect(k.closedir(3)).toBe(-errno('EIO'));
    expect(k.open('/dev/null', O.READ)).toBe(3); // 空いた FD は、次の open で使える
    // OPEN が返したハンドルを、CLOSE と CLOSEDIR に渡している
    const ops = device.operations();
    expect(ops.map((op) => op.command)).toEqual([0x03, 0x04, 0x03, 0x04, 0x0D, 0x0F]);
    expect(ops.map((op) => op.handle).filter((_, index) => index % 2 === 1)).toEqual([5, 6, 7]);
    // open は、フラグを mode として渡す
    expect(ops[0]?.argument[0]).toBe(O.READ);
    expect(ops[2]?.argument[0]).toBe(O.WRITE);
  });
});
