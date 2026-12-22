// サンプルアプリ（led・guess・memo・primes）を、シェルの行で動かして確かめる（Phase 5a。公開の前に足した）。
//
// 初期 FS（make が作った build/rootfs.json。配布物と同じ中身）で起動し、/bin のサンプルをそのまま使う。
// 終了の値は、program_exit に着いた時の HL で見る（tests/z80/commands.ts。Ctrl-C で終わったときは -EINTR）。
// サンプルが書いたものは、libc の lrx_write_all の入口で引数を読んで集める（writes）。時間は、4 MHz の
// T ステートで数える（Board の totalTStates）。
//
// docs/syscall.md の 8.1（SC-34〜SC-38）と 10 章（led・guess・memo・primes・4 本に共通）、要件 8.3、
// CMD-05〜CMD-07、EXE-06、ERR-03、TST-02 の 12。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CApp } from './apps';
import { cApp } from './apps';
import { O } from './bios';
import { breakAt, bytes, failAt, fillFs, readFile, runWithStatus, send } from './commands';
import { Kernel } from './kernel';
import { LrexMachine, PROMPT, hostFsWith } from './machine';

const ROOTFS = readFileSync(new URL('../../build/rootfs.json', import.meta.url), 'utf8');
const MANUAL = readFileSync(new URL('../../docs/manual.md', import.meta.url), 'utf8');
const led = cApp('bin', 'led');
const guess = cApp('bin', 'guess');
const memo = cApp('bin', 'memo');
const primes = cApp('bin', 'primes');

const MHZ_4 = 4_000_000;
/** システムコールの間隔の上限（SC-34。4 MHz で 0.5 秒）。 */
const MAX_SILENCE = 2_000_000;
/** Ctrl-C で終わったときの、終了の値（SC-16）。 */
const EINTR = -4;
const EIO = -5;
const ENOSPC = -28;
const MEMO = '/home/memo.txt';
const LED_TEXT = 'Counting on the LEDs. Press Ctrl-C to stop.\n';
const GUESS_TEXT =
  'Think of a number from 0 to 255. I will find it in 8 questions.\nAnswer y (yes) or n (no), and press Enter.\n';
const MEMO_TEXT = 'No memos yet. Try: memo buy milk\n';

/** files を足した初期 FS で起動する。 */
function boot(files: Readonly<Record<string, string | Uint8Array>> = {}): LrexMachine {
  const fs = hostFsWith(ROOTFS);
  for (const [path, content] of Object.entries(files)) {
    expect(fs.writeFile(path, typeof content === 'string' ? bytes(content) : content).ok).toBe(true);
  }
  return new LrexMachine({ hostFs: fs });
}

/** HostFS のファイルの中身（ASCII）。無ければ undefined。 */
function fileText(machine: LrexMachine, path: string): string | undefined {
  const { fs } = machine;
  if (fs === undefined || !fs.stat(path).ok) {
    return undefined;
  }
  return new TextDecoder().decode(readFile(fs, path));
}

/** 終わった後に、FD 3〜7 と HostFS のハンドルが残っていない（要件 EXE-06）。/dev/led はハンドルを持たないので、FD も見る。 */
function expectNothingOpen(machine: LrexMachine): void {
  expect(machine.fs?.handles()).toEqual([]);
  const k = new Kernel(machine);
  const all = [3, 4, 5, 6, 7];
  const fds = all.map(() => k.open('/dev/null', O.READ));
  expect(fds).toEqual(all);
  for (const fd of fds) {
    expect(k.close(fd)).toBe(0);
  }
}

interface Write {
  readonly fd: number;
  readonly text: string;
  /** 書く前の LED の値。 */
  readonly led: number;
  /** 書く前の、起動からの T ステート。 */
  readonly at: number;
}

/** アプリが lrx_write_all（fd HL、buf DE、len スタック。abi-z80.md 2.2）で書いたものを集める。 */
function writes(machine: LrexMachine, app: CApp) {
  const list: Write[] = [];
  const hook = () => {
    const state = machine.board.cpu.getState();
    const [low = 0, high = 0] = machine.peek(state.SP + 2, 2);
    list.push({
      fd: (state.H << 8) | state.L,
      text: String.fromCharCode(...machine.peek((state.D << 8) | state.E, low | (high << 8))),
      led: machine.board.leds.value,
      at: machine.board.totalTStates,
    });
  };
  return { list, address: app.symbol('_lrx_write_all'), hook };
}

/** アプリが read（fd HL、buf DE、len スタック）を呼んだときの、FD と長さを集める。 */
function reads(machine: LrexMachine, app: CApp) {
  const list: { readonly fd: number; readonly length: number }[] = [];
  const hooks = new Map([
    [
      app.symbol('_read'),
      () => {
        const state = machine.board.cpu.getState();
        const [low = 0, high = 0] = machine.peek(state.SP + 2, 2);
        list.push({ fd: (state.H << 8) | state.L, length: low | (high << 8) });
      },
    ],
  ]);
  return { hooks, list };
}

/**
 * main の入口から、main が戻った所（OS の main_returned）までの、システムコールの間隔の最大を測る。間隔は、
 * lrx_syscall の入口から次の入口まで。初めと終わり（最後の呼び出しから main が戻るまで）の区間も入れる。
 */
function silence(machine: LrexMachine, app: CApp) {
  const seen = { calls: 0, longest: 0, returned: 0 };
  let last = 0;
  const measure = () => {
    const now = machine.board.totalTStates;
    seen.longest = Math.max(seen.longest, now - last);
    last = now;
  };
  const hooks = new Map([
    [app.symbol('_main'), () => void (last = machine.board.totalTStates)],
    [
      app.symbol('_lrx_syscall'),
      () => {
        seen.calls++;
        measure();
      },
    ],
    [
      machine.symbol('main_returned'),
      () => {
        seen.returned++;
        measure();
      },
    ],
  ]);
  return { hooks, seen };
}

describe('led（SC-35。要件 8.3）', () => {
  it('案内の文の後、LED が 0 から 1 つずつ進み、255 の次に 0 になる。間隔は 4 MHz で 0.1〜0.15 秒。Ctrl-C で戻り、LED は最後の値のまま', () => {
    const machine = boot();
    const { list, address, hook } = writes(machine, led);
    const { hooks: quiet, seen } = silence(machine, led);
    // 1 回目は案内の文、2 回目が 0。301 回目（299 を書く所）で Ctrl-C を送ると、298 で止まる
    const stop = breakAt(machine, address, 301);
    const hooks = new Map([
      ...quiet,
      [
        address,
        () => {
          hook();
          stop.get(address)?.();
        },
      ],
    ]);
    const { output, status } = runWithStatus(machine, 'led', hooks, 300_000_000);
    expect(output).toBe(`${LED_TEXT}^C\n${PROMPT}`);
    expect(status).toBe(EINTR); // 自分では終わらない
    expect(list[0]).toMatchObject({ fd: 1, text: LED_TEXT, led: 0 });
    const steps = list.slice(1);
    expect(steps.map((write) => write.text)).toEqual(Array.from({ length: 300 }, (_, n) => `${n & 0xff}\n`));
    expect(new Set(steps.map((write) => write.fd))).toEqual(new Set([3]));
    // n を書く前の LED は n - 1（0 の前は、起動した時の 0）
    expect(steps.map((write) => write.led)).toEqual(Array.from({ length: 300 }, (_, n) => (n === 0 ? 0 : (n - 1) & 0xff)));
    expect(machine.board.leds.value).toBe(298 & 0xff);
    const intervals = steps.slice(1).map((write, index) => write.at - (steps[index]?.at ?? 0));
    expect(Math.min(...intervals)).toBeGreaterThanOrEqual(0.1 * MHZ_4);
    expect(Math.max(...intervals)).toBeLessThanOrEqual(0.15 * MHZ_4);
    // 一巡りの間、システムコールを空けすぎない（SC-34）
    expect(seen.calls).toBeGreaterThan(256);
    expect(seen.returned).toBe(0); // Ctrl-C で終わったので、main は戻らない
    expect(seen.longest).toBeLessThanOrEqual(MAX_SILENCE);
    expectNothingOpen(machine);
    // 続けて、ほかのコマンドが動く。LED はそのまま
    expect(runWithStatus(machine, 'echo ok').output).toBe(`ok\n${PROMPT}`);
    expect(machine.board.leds.value).toBe(298 & 0xff);
  });

  it('led > f では、案内の文だけが f に入り、LED が進む。引数は無視する', () => {
    const machine = boot();
    const hooks = breakAt(machine, led.symbol('_lrx_write_all'), 7); // 1 回目は案内の文、7 回目は 5
    expect(runWithStatus(machine, 'led 200 x > /home/f', hooks)).toEqual({ output: `^C\n${PROMPT}`, status: EINTR });
    expect(fileText(machine, '/home/f')).toBe(LED_TEXT);
    expect(machine.board.leds.value).toBe(4);
    expectNothingOpen(machine);
  });

  it('LED が開けない・数を書けないときは、エラーの文を出して 1 で終わる（SC-34）', () => {
    const machine = boot();
    // 開けなければ、案内の文も出さない
    expect(runWithStatus(machine, 'led', failAt(machine, led, '_open', 1, EIO).hooks)).toEqual({
      output: `led: I/O error\n${PROMPT}`,
      status: 1,
    });
    // 4 回目の lrx_write_all（2 を書く所）の失敗
    expect(runWithStatus(machine, 'led', failAt(machine, led, '_lrx_write_all', 4, EIO).hooks)).toEqual({
      output: `${LED_TEXT}led: I/O error\n${PROMPT}`,
      status: 1,
    });
    expect(machine.board.leds.value).toBe(1);
    expectNothingOpen(machine);
  });
});

describe('guess（SC-36。要件 8.3）', () => {
  const question = (asked: number) => `Is it ${asked} or more? `;

  /** number を思い浮かべた人の、8 回の質問の数と答え。 */
  function dialogue(number: number): { asked: number; answer: 'y' | 'n' }[] {
    let known = 0;
    return [128, 64, 32, 16, 8, 4, 2, 1].map((bit) => {
      const asked = known + bit;
      const answer = number >= asked ? 'y' : 'n';
      known = answer === 'y' ? asked : known;
      return { asked, answer };
    });
  }

  it.each([0, 1, 127, 128, 200, 255])('%i を、8 回ちょうどの質問で当てる。質問ごとの LED が尋ねた数で、終わりの LED が当てた数', (number) => {
    const machine = boot();
    const turns = dialogue(number);
    expect(send(machine, 'guess\r')).toEqual({ output: `guess\n${GUESS_TEXT}${question(128)}`, status: undefined });
    turns.forEach(({ asked, answer }, index) => {
      expect(machine.board.leds.value).toBe(asked);
      const next = turns[index + 1];
      expect(send(machine, `${answer}\r`)).toEqual(
        next === undefined
          ? { output: `${answer}\nYour number is ${number}.\n${PROMPT}`, status: 0 }
          : { output: `${answer}\n${question(next.asked)}`, status: undefined },
      );
    });
    expect(machine.board.leds.value).toBe(number);
    expectNothingOpen(machine);
  });

  it('ちょうど y か n の行だけを答えとする。ほかの行は尋ね直し、8 回に数えない（空の行・Y・yes・前後の空白・yn・長い行）', () => {
    const machine = boot();
    const wrong = ['', 'Y', 'N', 'yes', 'no', ' y', 'y ', 'yn', 'nn', '1', 'y'.repeat(100)];
    send(machine, 'guess\r');
    dialogue(200).forEach(({ asked, answer }, index) => {
      if (index === 0 || index === 3 || index === 7) {
        for (const line of wrong) {
          expect(send(machine, `${line}\r`), line).toEqual({
            output: `${line}\nPlease answer y or n.\n${question(asked)}`,
            status: undefined,
          });
          expect(machine.board.leds.value).toBe(asked);
        }
      }
      const { output, status } = send(machine, `${answer}\r`);
      expect(status).toBe(index === 7 ? 0 : undefined);
      if (index === 7) {
        expect(output).toBe(`${answer}\nYour number is 200.\n${PROMPT}`);
      }
    });
    expectNothingOpen(machine);
  });

  it('Ctrl-D（1 行目と途中）は、LF を出して、エラーの文を出さずに 1 で終わる。LED は最後に尋ねた数のまま', () => {
    const machine = boot();
    send(machine, 'guess\r');
    expect(send(machine, '\x04')).toEqual({ output: `\n${PROMPT}`, status: 1 });
    expect(machine.board.leds.value).toBe(128);
    send(machine, 'guess\r');
    send(machine, 'y\r');
    send(machine, 'n\r');
    expect(send(machine, '\x04')).toEqual({ output: `\n${PROMPT}`, status: 1 });
    expect(machine.board.leds.value).toBe(160);
    expectNothingOpen(machine);
  });

  it('入力待ちの Ctrl-C で、^C とプロンプトに戻る。LED は最後に尋ねた数のまま', () => {
    const machine = boot();
    send(machine, 'guess\r');
    send(machine, 'n\r');
    machine.board.uart.sendBreak();
    expect(send(machine, '')).toEqual({ output: `^C\n${PROMPT}`, status: EINTR });
    expect(machine.board.leds.value).toBe(64);
    expectNothingOpen(machine);
  });

  it('答えをファイルとパイプからも読める。LF で終わらない最後の答えも 1 行。1 バイトずつ読み、8 行目の LF より先は読まない', () => {
    const answers = dialogue(200).map(({ answer }) => answer);
    const questions = dialogue(200).map(({ asked }) => question(asked)).join('');
    const right = { output: `${GUESS_TEXT}${questions}Your number is 200.\n${PROMPT}`, status: 0 };
    const machine = boot({
      '/home/answers': `${answers.join('\n')}\n`,
      '/home/no-lf': answers.join('\n'),
      '/home/more': `${answers.join('\n')}\nY\n\n`,
    });
    // 8 行の「文字と LF」で、16 バイト。LF が無ければ、最後の 1 回はファイルの終わりを知る read
    const sixteen = Array.from({ length: 16 }, () => ({ fd: 0, length: 1 }));
    for (const line of ['guess < /home/answers', 'cat /home/answers | guess', 'guess < /home/no-lf', 'guess < /home/more']) {
      const { hooks, list } = reads(machine, guess);
      expect(runWithStatus(machine, line, hooks), line).toEqual(right);
      expect(list, line).toEqual(sixteen);
      expect(machine.board.leds.value).toBe(200);
    }
    // 引数は無視する
    expect(runWithStatus(machine, 'guess 7 < /home/answers')).toEqual(right);
    expectNothingOpen(machine);
  });

  it('NUL・0x80 以上のバイト・CR・とても長い行を含む行は、答えとしない。その後の答えで当てる', () => {
    const [y, n, LF] = [0x79, 0x6e, 0x0a];
    const wrong = [
      [y, 0x00, LF],
      [0x00, y, LF],
      [0x00, LF],
      [n, 0xff, LF],
      [y | 0x80, LF], // 上のビットを落とすと y と n
      [n | 0x80, LF],
      [y, 0x0d, LF], // ファイルの中の CR は、ふつうの文字
      [...Array.from({ length: 1000 }, () => y), LF], // tty の 1 行（127 文字）より長い
      [...Array.from({ length: 257 }, () => y), LF], // 文字の数を 8 ビットで数えると、1 文字に見える
    ];
    const turns = dialogue(200);
    const good = turns.flatMap(({ answer }) => [answer === 'y' ? y : n, LF]);
    const machine = boot({ '/home/binary': Uint8Array.from([...wrong.flat(), ...good]) });
    const { hooks, list } = reads(machine, guess);
    expect(runWithStatus(machine, 'guess < /home/binary', hooks)).toEqual({
      output: `${GUESS_TEXT}${`${question(128)}Please answer y or n.\n`.repeat(wrong.length)}${turns.map(({ asked }) => question(asked)).join('')}Your number is 200.\n${PROMPT}`,
      status: 0,
    });
    expect(list).toHaveLength(wrong.flat().length + good.length);
    expect(machine.board.leds.value).toBe(200);
    expectNothingOpen(machine);
  });

  it('答えの足りないファイル・空のファイル・答えでない最後の行は、LF を出して 1 で終わる', () => {
    const machine = boot({ '/home/short': 'y\nn\ny', '/home/empty': '', '/home/bad': 'y\nx' });
    expect(runWithStatus(machine, 'guess < /home/short')).toEqual({
      output: `${GUESS_TEXT}${question(128)}${question(192)}${question(160)}${question(176)}\n${PROMPT}`,
      status: 1,
    });
    expect(runWithStatus(machine, 'guess < /home/empty')).toEqual({ output: `${GUESS_TEXT}${question(128)}\n${PROMPT}`, status: 1 });
    expect(runWithStatus(machine, 'guess < /home/bad')).toEqual({
      output: `${GUESS_TEXT}${question(128)}${question(192)}Please answer y or n.\n${question(192)}\n${PROMPT}`,
      status: 1,
    });
    expectNothingOpen(machine);
  });

  it('LED が開けない・入力を読めないときは、エラーの文を出して 1 で終わる（SC-34）', () => {
    const machine = boot();
    expect(runWithStatus(machine, 'guess', failAt(machine, guess, '_open', 1, EIO).hooks)).toEqual({
      output: `guess: I/O error\n${PROMPT}`,
      status: 1,
    });
    // 3 回目の read（2 行目の 1 文字目）の失敗。質問の行は閉じない
    const third = failAt(machine, guess, '_read', 3, EIO);
    expect(send(machine, 'guess\ry\r', third.hooks)).toEqual({
      output: `guess\n${GUESS_TEXT}${question(128)}y\n${question(192)}guess: I/O error\n${PROMPT}`,
      status: 1,
    });
    expect(third.seen.count).toBe(3);
    expectNothingOpen(machine);
  });

  it('どの write が失敗しても、その場で文を出して 1 で終わる（SC-34。続きを出さない）', () => {
    const machine = boot({ '/home/answers': bytes('y\n'.repeat(8)) });
    const all = failAt(machine, guess, '_lrx_write_all', 0, 0);
    const right = runWithStatus(machine, 'guess < /home/answers', all.hooks);
    expect(right.status).toBe(0);
    expect(all.seen.count).toBe(1 + 8 * 4 + 1 + 3); // 紹介の文、質問ごとの LED と 3 つの文、最後の LED と 3 つの文
    let shown = -1;
    for (let fail = 1; fail <= all.seen.count; fail++) {
      const { output, status } = runWithStatus(machine, 'guess < /home/answers', failAt(machine, guess, '_lrx_write_all', fail, ENOSPC).hooks);
      const message = `guess: No space left on device\n${PROMPT}`;
      expect(status, `write ${fail}`).toBe(1);
      expect(output.endsWith(message), `write ${fail}`).toBe(true);
      const before = output.slice(0, -message.length);
      expect(right.output.startsWith(before), `write ${fail}`).toBe(true);
      expect(before.length, `write ${fail}`).toBeGreaterThanOrEqual(shown); // 失敗が後なら、出した文も同じか長い
      shown = before.length;
    }
    expectNothingOpen(machine);
  });
});

describe('memo（SC-37。要件 8.3）', () => {
  it('無いときの案内（0 で終わる）、新しく作る、追記する、引数のつなぎ、空の引数。どのディレクトリからも同じファイル', () => {
    const machine = boot();
    expect(runWithStatus(machine, 'memo')).toEqual({ output: `${MEMO_TEXT}${PROMPT}`, status: 0 });
    expect(fileText(machine, MEMO)).toBeUndefined(); // 読むだけでは作らない
    expect(runWithStatus(machine, 'memo buy milk')).toEqual({ output: PROMPT, status: 0 });
    expect(fileText(machine, MEMO)).toBe('buy milk\n');
    // 引用符の外の空白は 1 つになり、中の空白は残る
    expect(runWithStatus(machine, 'memo   call   "Alice  B"  at 3')).toEqual({ output: PROMPT, status: 0 });
    expect(runWithStatus(machine, 'memo ""')).toEqual({ output: PROMPT, status: 0 });
    expect(runWithStatus(machine, 'memo "" x ""')).toEqual({ output: PROMPT, status: 0 });
    const HOME = 'lrex:/tmp$ ';
    expect(runWithStatus(machine, 'cd /tmp').output).toBe(HOME);
    expect(runWithStatus(machine, 'memo from tmp')).toEqual({ output: HOME, status: 0 });
    const all = 'buy milk\ncall Alice  B at 3\n\n x \nfrom tmp\n';
    expect(fileText(machine, MEMO)).toBe(all);
    expect(fileText(machine, '/tmp/memo.txt')).toBeUndefined();
    expect(runWithStatus(machine, 'memo')).toEqual({ output: `${all}${HOME}`, status: 0 });
    expectNothingOpen(machine);
  });

  it('memo | grep milk、memo > f。rm /home/memo.txt の後は、案内に戻る', () => {
    const machine = boot({ [MEMO]: 'buy milk\ncall Alice\nmilk again\n' });
    expect(runWithStatus(machine, 'memo | grep milk')).toEqual({ output: `buy milk\nmilk again\n${PROMPT}`, status: 0 });
    expect(runWithStatus(machine, 'memo > /home/copy')).toEqual({ output: PROMPT, status: 0 });
    expect(fileText(machine, '/home/copy')).toBe(fileText(machine, MEMO));
    expect(runWithStatus(machine, 'rm /home/memo.txt')).toEqual({ output: PROMPT, status: 0 });
    expect(runWithStatus(machine, 'memo')).toEqual({ output: `${MEMO_TEXT}${PROMPT}`, status: 0 });
    expectNothingOpen(machine);
  });

  it.each([0, 1, 127, 128, 129, 256, 1000])('%i バイトのメモを、そのまま写す（バッファは 128 バイト）', (length) => {
    const text = Array.from({ length }, (_, index) => (index % 50 === 49 ? '\n' : String.fromCharCode(0x21 + (index % 90)))).join('');
    const machine = boot({ [MEMO]: text });
    expect(runWithStatus(machine, 'memo > /home/copy')).toEqual({ output: PROMPT, status: 0 });
    expect(fileText(machine, '/home/copy')).toBe(text);
    expectNothingOpen(machine);
  });

  it('空きが足りないときは、前のメモと書けた分が残り、ENOSPC の文と 1。空けた後のメモは、その行に続く（SC-37。FS-06）', () => {
    const machine = boot({ [MEMO]: 'first\n' });
    if (machine.fs !== undefined) {
      fillFs(machine.fs, 6);
    }
    expect(runWithStatus(machine, 'memo buy milk')).toEqual({ output: `memo: No space left on device\n${PROMPT}`, status: 1 });
    expect(fileText(machine, MEMO)).toBe('first\nbuy mi');
    // 空きが 0 になってからも、読める
    expect(runWithStatus(machine, 'memo x')).toEqual({ output: `memo: No space left on device\n${PROMPT}`, status: 1 });
    expect(runWithStatus(machine, 'memo')).toEqual({ output: `first\nbuy mi${PROMPT}`, status: 0 });
    // 空きを作ると、次のメモは、LF の無い行の続きになる。その次からは、新しい行
    expect(runWithStatus(machine, 'rm /home/fill0')).toEqual({ output: PROMPT, status: 0 });
    expect(runWithStatus(machine, 'memo next')).toEqual({ output: PROMPT, status: 0 });
    expect(runWithStatus(machine, 'memo last')).toEqual({ output: PROMPT, status: 0 });
    expect(fileText(machine, MEMO)).toBe('first\nbuy minext\nlast\n');
    expectNothingOpen(machine);
  });

  it('/home/memo.txt がディレクトリなら EISDIR。/home が無いときの追記は ENOENT、引数なしは案内', () => {
    const machine = boot();
    expect(runWithStatus(machine, `mkdir ${MEMO}`)).toEqual({ output: PROMPT, status: 0 });
    const directory = { output: `memo: Is a directory\n${PROMPT}`, status: 1 };
    expect(runWithStatus(machine, 'memo')).toEqual(directory);
    expect(runWithStatus(machine, 'memo buy milk')).toEqual(directory);
    // 初期 FS から /home を除いた FS
    const image = JSON.parse(ROOTFS) as { entries: { path: string }[] };
    image.entries = image.entries.filter(({ path }) => path !== '/home' && !path.startsWith('/home/'));
    const none = new LrexMachine({ hostFs: hostFsWith(JSON.stringify(image)) });
    expect(runWithStatus(none, 'memo buy milk')).toEqual({ output: `memo: No such file or directory\n${PROMPT}`, status: 1 });
    expect(runWithStatus(none, 'memo')).toEqual({ output: `${MEMO_TEXT}${PROMPT}`, status: 0 });
    expectNothingOpen(machine);
    expectNothingOpen(none);
  });

  it('read・close のエラーは、文を出して 1（SC-34）', () => {
    const machine = boot({ [MEMO]: 'first\n' });
    const failed = { output: `memo: I/O error\n${PROMPT}`, status: 1 };
    expect(runWithStatus(machine, 'memo', failAt(machine, memo, '_read', 1, EIO).hooks)).toEqual(failed);
    expect(runWithStatus(machine, 'memo', failAt(machine, memo, '_close', 1, EIO).hooks)).toEqual({
      output: `first\nmemo: I/O error\n${PROMPT}`,
      status: 1,
    });
    // 2 回目の close は、標準出力（メモは、もう出ている）
    expect(runWithStatus(machine, 'memo', failAt(machine, memo, '_close', 2, EIO).hooks)).toEqual({
      output: `first\nmemo: I/O error\n${PROMPT}`,
      status: 1,
    });
    expect(runWithStatus(machine, 'memo x', failAt(machine, memo, '_close', 1, EIO).hooks)).toEqual(failed);
    expectNothingOpen(machine);
  });

  it('書いている途中・読んでいる途中の Ctrl-C でも、FD とハンドルが残らない（EXE-06）。次のメモは、途中までの行に続く（SC-37）', () => {
    const machine = boot();
    // 3 回目の lrx_write_all（"b" を書く所）で送る: "a " までが残る
    expect(runWithStatus(machine, 'memo a b', breakAt(machine, memo.symbol('_lrx_write_all'), 3))).toEqual({
      output: `^C\n${PROMPT}`,
      status: EINTR,
    });
    expect(fileText(machine, MEMO)).toBe('a ');
    expect(runWithStatus(machine, 'memo', breakAt(machine, memo.symbol('_read'), 1))).toEqual({ output: `^C\n${PROMPT}`, status: EINTR });
    expect(runWithStatus(machine, 'memo next')).toEqual({ output: PROMPT, status: 0 });
    expect(fileText(machine, MEMO)).toBe('a next\n');
    expectNothingOpen(machine);
  });
});

describe('primes（SC-38。要件 8.3）', () => {
  /** 2 から limit までの素数（サンプルの試し割りとは別の、ふるいで求める）。 */
  function sieve(limit: number): number[] {
    const composite = new Uint8Array(limit + 1);
    const found: number[] = [];
    for (let number = 2; number <= limit; number++) {
      if (composite[number] === 0) {
        found.push(number);
        for (let multiple = number * 2; multiple <= limit; multiple += number) {
          composite[multiple] = 1;
        }
      }
    }
    return found;
  }
  const lines = (numbers: readonly number[]) => numbers.map((number) => `${number}\n`).join('');

  it('引数なしは 100 まで（25 個）。上限は、その数を含む（0・1 は何も出さない。2・3・4・96・97、先頭の 0）', () => {
    const machine = boot();
    expect(sieve(100)).toHaveLength(25);
    expect(runWithStatus(machine, 'primes')).toEqual({ output: `${lines(sieve(100))}${PROMPT}`, status: 0 });
    const cases: readonly (readonly [string, readonly number[]])[] = [
      ['0', []],
      ['1', []],
      ['2', [2]],
      ['3', [2, 3]],
      ['4', [2, 3]],
      ['9', [2, 3, 5, 7]],
      ['96', sieve(96)],
      ['97', [...sieve(96), 97]],
      ['0010', [2, 3, 5, 7]],
    ];
    for (const [limit, expected] of cases) {
      expect(runWithStatus(machine, `primes ${limit}`), limit).toEqual({ output: `${lines(expected)}${PROMPT}`, status: 0 });
    }
    expectNothingOpen(machine);
  });

  it('1,000 までを、別に求めた並びと比べる。primes > f、primes 1000 | wc', () => {
    const machine = boot();
    expect(runWithStatus(machine, 'primes 1000 > /home/f')).toEqual({ output: PROMPT, status: 0 });
    expect(fileText(machine, '/home/f')).toBe(lines(sieve(1000)));
    expect(runWithStatus(machine, 'primes 1000 | wc')).toEqual({ output: `    168     168     643\n${PROMPT}`, status: 0 });
    expectNothingOpen(machine);
  });

  it('いちばん大きい上限の 32,767 まで（3,512 個）。その間、システムコールを 0.5 秒より長く空けない（SC-34）', () => {
    const machine = boot();
    const { hooks, seen } = silence(machine, primes);
    const { output, status } = runWithStatus(machine, 'primes 32767', hooks, 1_000_000_000);
    expect(output).toBe(`${lines(sieve(32767))}${PROMPT}`);
    expect(status).toBe(0);
    expect(seen.calls).toBeGreaterThanOrEqual(3512);
    expect(seen.returned).toBe(1); // 最後の素数を書いてから戻るまでも、測った
    expect(seen.longest).toBeLessThanOrEqual(MAX_SILENCE);
    expectNothingOpen(machine);
  });

  it.each(['32768', '65538', '-1', '+1', 'x', '1x', '""', '" 1"', '10 20', '10 x'])('primes %s は EINVAL。何も出力しない', (args) => {
    const machine = boot();
    expect(runWithStatus(machine, `primes ${args} > /home/f`)).toEqual({ output: `primes: Invalid argument\n${PROMPT}`, status: 1 });
    expect(fileText(machine, '/home/f')).toBe('');
    expectNothingOpen(machine);
  });

  it('出力の途中の Ctrl-C で、すぐに戻る', () => {
    const machine = boot();
    // 4 回目（7 を書く所）で送る
    expect(runWithStatus(machine, 'primes', breakAt(machine, primes.symbol('_lrx_write_all'), 4))).toEqual({
      output: `2\n3\n5\n^C\n${PROMPT}`,
      status: EINTR,
    });
    expectNothingOpen(machine);
  });
});

describe('操作マニュアルの 3.4（AD-36）', () => {
  it('guess と led の text の枠（manual.test.ts は打たない）が、実際の出力と同じ', () => {
    const block = /```text\n(lrex:\/\$ guess\n[^`]*)```/.exec(MANUAL)?.[1] ?? '';
    const answers = [...block.matchAll(/ or more\? (.*)$/gm)].map((match) => match[1] ?? '');
    expect(answers).toHaveLength(8);
    const machine = boot();
    let shown = PROMPT + machine.line('guess');
    for (const answer of answers) {
      shown += machine.line(answer);
    }
    shown += runWithStatus(machine, 'led', breakAt(machine, led.symbol('_lrx_write_all'), 5)).output.replace(/^/, 'led\n');
    // 枠の最後のプロンプトは、終わりの空白を書いていない
    expect(shown).toBe(block.replace(/\$\n$/, '$ '));
  });
});

describe('4 本に共通（SC-34。要件 CMD-05〜CMD-07、ERR-03）', () => {
  it('標準出力が /dev/led: 数でない行は EINVAL の文と 1。primes の数の行は LED に出る', () => {
    const machine = boot();
    for (const name of ['led', 'guess', 'memo']) {
      expect(runWithStatus(machine, `${name} > /dev/led`), name).toEqual({ output: `${name}: Invalid argument\n${PROMPT}`, status: 1 });
      expect(machine.board.leds.value).toBe(0);
    }
    // メモがあるときも同じ（1 行目が数なら、そこまで LED に出る）
    expect(machine.fs?.writeFile(MEMO, bytes('5\nbuy milk\n')).ok).toBe(true);
    expect(runWithStatus(machine, 'memo > /dev/led')).toEqual({ output: `memo: Invalid argument\n${PROMPT}`, status: 1 });
    // LF で終わらない最後の行の誤りは、閉じて初めて分かる（SC-37。Codex 6E-M01）。正しい数なら、LED に出る
    for (const [text, output, status] of [['300', 'memo: Invalid argument\n', 1], ['5\n42', '', 0]] as const) {
      expect(machine.fs?.writeFile(MEMO, bytes(text)).ok).toBe(true);
      expect(runWithStatus(machine, 'memo > /dev/led'), text).toEqual({ output: `${output}${PROMPT}`, status });
    }
    expect(machine.board.leds.value).toBe(42);
    // 100 までは全部、LED に出せる。257 で失敗し、その前の 251 が残る
    expect(runWithStatus(machine, 'primes > /dev/led')).toEqual({ output: PROMPT, status: 0 });
    expect(machine.board.leds.value).toBe(97);
    expect(runWithStatus(machine, 'primes 300 > /dev/led')).toEqual({ output: `primes: Invalid argument\n${PROMPT}`, status: 1 });
    expect(machine.board.leds.value).toBe(251);
    expectNothingOpen(machine);
  });

  it('標準出力が、容量を使い切った FS のファイル: ENOSPC の文と 1', () => {
    const machine = boot();
    if (machine.fs !== undefined) {
      fillFs(machine.fs);
    }
    for (const name of ['led', 'guess', 'memo', 'primes']) {
      expect(runWithStatus(machine, `${name} > /home/f`), name).toEqual({ output: `${name}: No space left on device\n${PROMPT}`, status: 1 });
      expect(fileText(machine, '/home/f')).toBe('');
    }
    expect(machine.board.leds.value).toBe(0); // led と guess は、文を書けなければ、LED にも出さない
    expectNothingOpen(machine);
  });
});
