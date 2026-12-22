// 初期 FS（make rootfs が作った build/rootfs.json）で起動し、外部コマンドを動かす（Phase 3 Step 4。
// docs/architecture.md の AD-30・AD-36。要件 FS-08、CMD-04、CMD-05、TST-01）。サンプルアプリの動きは samples.test.ts。
// HostFS は Z80-Lens の本物で、イメージを Import の検査に通して読み込む。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LrexMachine, PROMPT, banner, hostFsWith } from './machine';

const ROOTFS = readFileSync(new URL('../../build/rootfs.json', import.meta.url), 'utf8');
const README = readFileSync(new URL('../../rootfs/home/readme.txt', import.meta.url), 'utf8');

function boot(): LrexMachine {
  return new LrexMachine({ hostFs: hostFsWith(ROOTFS) });
}

/** 1 行を打って、エコーの後に出たもの（コマンドの出力と、次のプロンプト）を返す。 */
function run(machine: LrexMachine, text: string): string {
  const output = machine.line(text);
  expect(output.startsWith(`${text}\n`)).toBe(true);
  return output.slice(text.length + 1);
}

describe('初期 FS（build/rootfs.json）', () => {
  it('起動して、要件 FS-08 の構成を ls で見られる。/bin のコマンドが動く', () => {
    const machine = boot();
    expect(machine.boot.text.replace(/\r\n/g, '\n')).toBe(banner('HostFS (protocol 1)'));
    expect(run(machine, 'ls')).toBe(`bin  dev  etc  home  tmp\n${PROMPT}`);
    expect(run(machine, 'ls /bin')).toBe(
      `cat  cp  grep  guess  head  hello  hexdump  led  ls  memo  mkdir  primes  rm  uname  wc\n${PROMPT}`,
    );
    expect(run(machine, 'ls /dev')).toBe(`dip  led  null  tty\n${PROMPT}`);
    expect(run(machine, 'ls /etc')).toBe(PROMPT);
    expect(run(machine, 'ls /tmp')).toBe(PROMPT);
    expect(run(machine, 'ls /home')).toBe(`readme.txt\n${PROMPT}`);
    expect(run(machine, 'cat /home/readme.txt')).toBe(`${README}${PROMPT}`);
    expect(run(machine, 'hello LrexOS')).toBe(`Hello from a C application!\nLrexOS\n${PROMPT}`);
    expect(run(machine, 'help')).toContain(
      'External commands (in /bin):\n  ls [-1] [path]   cat [file...]   cp src dst   rm file...\n  mkdir dir...   uname   hello [arg...]\n  grep text [file...]   wc [file...]   head [-n lines] [file]\n  hexdump [file...]\n',
    );
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('完成のイメージ（計画 24。docs/qiita-lrexos-spec.md）の hexdump と、ls -1 /bin | grep c の行（Phase 4 Step 4）', () => {
    const machine = boot();
    const HOME = 'lrex:/home$ ';
    expect(run(machine, 'cd /home')).toBe(HOME);
    expect(run(machine, 'echo Hello, LrexOS! > hello.txt')).toBe(HOME);
    expect(run(machine, 'hexdump hello.txt')).toBe(
      `00000000  48 65 6C 6C 6F 2C 20 4C  72 65 78 4F 53 21 0A     |Hello, LrexOS!.|\n${HOME}`,
    );
    expect(run(machine, 'ls -1 /bin | grep c')).toBe(`cat\ncp\nwc\n${HOME}`);
    expect(run(machine, 'wc hello.txt readme.txt | head -n 1')).toBe(`      1       2      15 hello.txt\n${HOME}`);
    expect(machine.fs?.handles()).toEqual([]);
  });

  it('readme.txt は、ASCII の文で、LF で終わる（OS が出す文は英語。要件 ERR-04 にそろえる）', () => {
    expect(README).toMatch(/^[\x20-\x7e\n]+\n$/);
    expect(README).toContain('Try the samples: led, guess, memo, primes\n'); // help に載せないので、ここで知らせる（AD-36）
  });
});
