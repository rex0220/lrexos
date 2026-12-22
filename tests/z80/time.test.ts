// 起動・コマンド・HostFS の転送・システムコールが使う時間を、T ステートで測る（要件 MSR-02 の 1。
// docs/architecture.md の AD-40）。
//
// - 初期 FS（make が作った build/rootfs.json。配布物と同じ中身）で起動し、行の Enter を渡してから、次の入力待ちに
//   着くまでを数える。打つ速さと、画面への送信の待ち（Z80-Lens の UART はいつも送れる）は入らない。
// - 行の文字は 1 度に届けるので、エコーと行の解析の時間を含む。
// - 値は、同じイメージと同じ入力なら、いつも同じになる。合否にしない（要件 HFS-08。場面が正しく動いたことだけを
//   確かめる）。測った値は build/time.txt に書く（CI の記録に残す）。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { SYS, sysargs } from './asm';
import { BUF, Bios, O, le16, pattern } from './bios';
import { bytes } from './commands';
import { LRX, REC, calls, cstring, lrx } from './lrx';
import { LrexMachine, PROMPT, VERSION, hostFsWith } from './machine';

const ROOTFS = readFileSync(new URL('../../build/rootfs.json', import.meta.url), 'utf8');
const CLOCK = 4_000_000;

/** 場面の名前、T ステート、運んだか読んだバイト数（1 バイトあたりを出す場面だけ）。 */
const measured: [string, number, number | undefined][] = [];

function record(name: string, tStates: number, size?: number): void {
  expect(tStates, name).toBeGreaterThan(0);
  measured.push([name, tStates, size]);
}

/** 16 KiB の文（64 文字の行が 256 行。どの行にも Z は無い）。 */
const TEXT_16K = bytes(`${'abcdefg '.repeat(7)}abcdefg\n`.repeat(256));

/** files を足した初期 FS の、/home で待っている machine。 */
function boot(files: Readonly<Record<string, Uint8Array>> = {}): LrexMachine {
  const fs = hostFsWith(ROOTFS);
  for (const [path, data] of Object.entries(files)) {
    expect(fs.writeFile(path, data).ok).toBe(true);
  }
  const machine = new LrexMachine({ hostFs: fs });
  expect(machine.line('cd /home')).toBe('cd /home\nlrex:/home$ ');
  return machine;
}

describe('時間の測定（要件 MSR-02 の 1）', () => {
  afterAll(() => {
    const lines = [`LrexOS ${VERSION} time report (T-states, and ms at 4 MHz)`, '', `${'scene'.padEnd(46)}${'T-states'.padStart(12)}${'ms'.padStart(10)}${'T/byte'.padStart(9)}`];
    for (const [name, tStates, size] of measured) {
      const perByte = size === undefined ? '' : (tStates / size).toFixed(1);
      lines.push(`${name.padEnd(46)}${String(tStates).padStart(12)}${((tStates / CLOCK) * 1000).toFixed(2).padStart(10)}${perByte.padStart(9)}`.trimEnd());
    }
    lines.push('', 'commands: from Enter to the next prompt, with the echo of the line. The values are records, not limits.');
    mkdirSync(new URL('../../build/', import.meta.url), { recursive: true });
    writeFileSync(new URL('../../build/time.txt', import.meta.url), `${lines.join('\n')}\n`);
  });

  it('起動と reboot', () => {
    record('boot (no HostFS)', new LrexMachine({ hostFs: 'none' }).boot.tStates);
    const machine = new LrexMachine({ hostFs: hostFsWith(ROOTFS) });
    record('boot (HostFS)', machine.boot.tStates);
    const before = machine.board.totalTStates;
    expect(machine.line('reboot').endsWith(PROMPT)).toBe(true);
    record('reboot', machine.board.totalTStates - before);
  });

  it('組み込みコマンドと外部コマンド', () => {
    const biggest = LRX.limit - LRX.load - LRX.stackMin;
    const machine = boot({
      '/home/text': TEXT_16K,
      '/home/data': pattern(256),
      '/bin/big': lrx([0x11, 0x00, 0x00, 0xc9, ...new Array<number>(biggest - 4).fill(0)]), // LD DE,0 / RET
    });
    const home = 'lrex:/home$ ';
    /** 行、エコーの後に出るはずのもの（プロンプトの前まで。undefined は、何か出て、エラーの文でないこと）、読む大きさ。 */
    const scenes: readonly (readonly [string, string?, number?])[] = [
      ['', ''],
      ['echo hello', 'hello\n'],
      ['pwd', '/home\n'],
      ['cd /home', ''],
      ['help'],
      ['echo hello > out', ''],
      ['nosuch', 'nosuch: No such file or directory\n'],
      ['hello'],
      ['big', ''],
      ['uname'],
      ['ls /'],
      ['ls /bin'],
      ['cat readme.txt'],
      ['mkdir d', ''],
      ['cp text copy', '', TEXT_16K.length],
      ['rm copy', ''],
      ['cat text > /dev/null', '', TEXT_16K.length],
      ['cat text', undefined, TEXT_16K.length],
      ['grep Z text', '', TEXT_16K.length],
      ['wc text', '    256    2048   16384 text\n', TEXT_16K.length],
      ['head text'],
      ['hexdump data', undefined, 256],
      ['cat text | wc', '    256    2048   16384\n', TEXT_16K.length],
      ['memo buy milk', ''],
      ['primes 100'],
    ];
    for (const [line, expected, size] of scenes) {
      const before = machine.board.totalTStates;
      const output = machine.line(line);
      const spent = machine.board.totalTStates - before;
      expect(output.startsWith(`${line}\n`) && output.endsWith(home), line).toBe(true);
      const shown = output.slice(line.length + 1, -home.length);
      if (expected === undefined) {
        expect(shown, line).not.toMatch(/^\w+: /m);
        expect(shown.length, line).toBeGreaterThan(0);
      } else {
        expect(shown, line).toBe(expected);
      }
      const name = line === '' ? '(empty line)' : line === 'big' ? `big (${biggest} B image)` : line;
      record(name, spent, size);
    }
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('HostFS の転送（bios_fs_read・bios_fs_write を直接呼ぶ。開く・閉じるは含まない）', () => {
    for (const size of [1, 256, 512, 16384, 32767]) {
      const machine = new LrexMachine();
      const bios = new Bios(machine);
      const data = pattern(size);
      machine.poke(BUF, data);
      const transfer = (name: string, handle: number) => {
        const result = machine.call(name, { a: handle, de: BUF, stack: [le16(size)] });
        expect(result.value).toBe(size);
        return result.tStates;
      };
      const out = bios.open('/f', O.WRITE | O.CREATE);
      record(`bios_fs_write ${size} B`, transfer('_bios_fs_write', out), size === 1 ? undefined : size);
      expect(bios.close(out)).toBe(0);
      machine.poke(BUF, new Array<number>(size).fill(0));
      const input = bios.open('/f', O.READ);
      record(`bios_fs_read ${size} B`, transfer('_bios_fs_read', input), size === 1 ? undefined : size);
      expect(bios.close(input)).toBe(0);
      expect(machine.peek(BUF, size)).toEqual([...data]);
    }
  });

  it('システムコール 1 回（アプリの RST 08h から戻るまで）', () => {
    const path = 0x01e0;
    const directory = 0x01f0;
    const buffer = 0x4000;
    const blocks: readonly (readonly [string, readonly number[], number])[] = [
      ['syscall uname', sysargs(SYS.UNAME, buffer), 0],
      ['syscall open (/home/f)', sysargs(SYS.OPEN, path, O.READ), 3],
      ['syscall read 1 B', sysargs(SYS.READ, 3, buffer, 1), 1],
      ['syscall read 512 B', sysargs(SYS.READ, 3, buffer, 512), 512],
      ['syscall stat (/home/f)', sysargs(SYS.STAT, path, buffer), 0],
      ['syscall write 0 B', sysargs(SYS.WRITE, 1, buffer, 0), 0],
      ['syscall close', sysargs(SYS.CLOSE, 3), 0],
      ['syscall opendir (/bin)', sysargs(SYS.OPENDIR, directory), 3],
    ];
    const machine = boot({
      '/home/f': pattern(600),
      '/bin/calls': lrx(calls(blocks.map(([, block]) => block), [[path, cstring('/home/f')], [directory, cstring('/bin')]]), { stackSize: 256 }),
    });
    // RST 08h の行き先（0x0008）に着いた時から、戻った所（その命令の次。結果をしまう命令）に着くまで
    const spent: number[] = [];
    let started = 0;
    machine.board.uart.receive(Array.from('calls\r', (c) => c.charCodeAt(0)));
    const returns = blocks.map((_, index) => LRX.load + 8 * index + 4);
    machine.runStopping([0x0008, ...returns], (pc) => {
      if (pc === 0x0008) {
        started = machine.board.totalTStates;
      } else {
        spent.push(machine.board.totalTStates - started + 11); // RST は 11 T ステート
      }
    });
    expect(spent.length).toBe(blocks.length);
    blocks.forEach(([name, , result], index) => {
      expect(machine.peek(REC + 8 + 2 * index, 2), name).toEqual(le16(result));
      record(name, spent[index] ?? 0);
    });
    expect(machine.fs?.handles()).toEqual([]);
  });
});
