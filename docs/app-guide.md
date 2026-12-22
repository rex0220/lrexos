# LrexOS アプリの作り方

版 0.4（v1.0.0 の後。大きさの約束と、途中まで書けたファイル）　2026-12-22

## 0. この文書について

- LrexOS の上で動くアプリを、C で書いて動かすまでの案内です。C を少し書ける人を読み手にしています。Z80 の知識は要りません。
- 動きの正本は設計書です。関数とシステムコールは [syscall.md](syscall.md)、番地と呼び出しの約束は [abi-z80.md](abi-z80.md)、実行形式は [executable-format.md](executable-format.md) が決めます。食い違ったら、この文書を直します（[architecture.md](architecture.md) の `AD-41`）。
- コマンドの使い方は [manual.md](manual.md)、OS の中を読む・変えるときは [os-guide.md](os-guide.md) を見てください。
- 2 章と 3 章のソースと `console` の枠は、テスト（[tests/z80/guide.test.ts](../tests/z80/guide.test.ts)）が、この文書から取り出して、作って動かし、出力が同じことを確かめています。`console` の枠は、どれも、初期 FS の `/bin` に `upper` と `total` を足して起動した直後から始まります。続けて打つと、前の例で作ったファイルの分だけ、出力が変わることがあります。

## 1. 用意するもの

| もの | 使うところ |
|---|---|
| [SDCC](https://sdcc.sourceforge.net/) **4.6.0**（`sdcc`・`sdasz80`・`sdar` が PATH にあること） | C のコンパイルとリンク。ほかの版では、`make` が止まります |
| Node.js 24 | 実行形式（LRX）と初期 FS を作る道具 |
| GNU Make | ビルド |
| ブラウザー | <https://rex0220.github.io/z80-lens/?mode=lrexos> で動かす |

リポジトリを取り出して、一度ビルドします。ここまで通れば、準備は終わりです。

```sh
git clone https://github.com/rex0220/lrexos.git
cd lrexos
make
```

## 2. 最初のアプリ

英字の小文字を大文字にする `upper` を作ります。ファイルの名前を渡せばそのファイルを、渡さなければ標準入力を読みます。

### 2.1 書く

`apps/upper/upper.c` を作ります。1 つのアプリは、1 つの C のファイルです。ファイルの名前が、アプリの名前になります。

```c
/* apps/upper/upper.c: 英字の小文字を大文字にして出す */
#include <lrexos.h>
#include <stdlib.h>

#define STDIN_FD  0
#define STDOUT_FD 1

static char buffer[512];

/* fd を終わりまで読み、大文字にして標準出力へ書く。0 か、負のエラー番号を返す */
static int upper(int fd)
{
    int size;
    int index;
    while ((size = read(fd, buffer, sizeof buffer)) > 0) {
        int result;
        for (index = 0; index < size; index++) {
            if (buffer[index] >= 'a' && buffer[index] <= 'z') {
                buffer[index] -= 'a' - 'A';
            }
        }
        result = lrx_write_all(STDOUT_FD, buffer, (size_t)size);
        if (result < 0) {
            return result;
        }
    }
    return size;
}

int main(int argc, char **argv)
{
    int fd     = STDIN_FD;
    int result = 0;
    if (argc > 1) {
        fd = open(argv[1], O_READ);
        result = fd;
    }
    if (result >= 0) {
        result = upper(fd);
    }
    if (result == 0) {
        result = close(STDOUT_FD); /* 最後に書いた分の失敗は、閉じて初めて分かることがある */
    }
    if (result < 0) {
        lrx_perror("upper", result);
        return EXIT_FAILURE;
    }
    return EXIT_SUCCESS; /* 読んだファイルは、OS が閉じる */
}
```

### 2.2 ビルドする

```sh
make
```

`apps/` の下のアプリは、`make` が自分で見つけます。Makefile は直しません。うまくいくと、終わりのほうに次の行が出ます。

```text
build/bin/upper.lrx: load 0x0100 entry 0x0100 image 1061 B bss 512 B stack 1024 B
```

| できるもの | 中身 |
|---|---|
| `build/bin/upper.lrx` | アプリの実行形式 |
| `build/rootfs.json` | `upper` を `/bin` に入れた初期 FS |
| `build/link/bin/upper.map`・`build/link/bin/upper.noi` | 番地と記号の一覧（6.3） |

リポジトリの外に置いたソースも作れます: `make APP_C=<ソースのパス>/upper.c apps`。このとき、初期 FS（`build/rootfs.json`）は作り直しません。パスに空白を入れないでください。

### 2.3 ブラウザーで動かす

公開しているページの LrexOS に、作ったアプリを入れます。自分のパソコンの中のファイルを、ページが読むだけです。どこにも送りません。

| やり方 | 手順 |
|---|---|
| **アプリだけを置く** | 1. LrexOS モードで **Run** を押し、プロンプトが出たら **Pause** を押す<br>2. **ファイル** のパネルで `bin/` を開き、**ファイルを置く…** で `build/bin/upper.lrx` を選ぶ<br>3. **Run** を押し、ターミナルで `echo hello \| upper.lrx` と打つ |
| **初期 FS ごと入れ替える** | 1. **Pause** を押し（止まっていれば要りません）、**Import…** で `build/rootfs.json` を選ぶ<br>2. **Run** を押し、ターミナルで `echo hello \| upper` と打つ。ページの中の、ほかのファイルは無くなります |

- どちらも、`HELLO` と出れば成功です。
- `upper` だけを打つと、キーボードからの入力を待ちます。1 行打つたびに、大文字にして出します。終わるには、行の先頭で Ctrl-D を押します。
- コマンドの名前は、`/bin` の中のファイルの名前そのものです。`upper` と打ちたいときは、置く前に、ファイルの名前を `upper` に変えます。
- `/bin` のほかに置いたときは、`/home/upper.lrx` のように、`/` を含むパスで打ちます。
- 置いたファイルは、**ページの中だけ** にあります。残し方は 5.4 を見てください。

### 2.4 試す

`.lrx` を付けたまま置いたときは、打つ名前を `upper.lrx` に読み替えてください（3.2 の `total` も同じです）。アプリが出すエラーの文の `upper:` は、変わりません。

```console
lrex:/$ echo hello | upper
HELLO
lrex:/$ upper /home/readme.txt
WELCOME TO LREXOS.
TYPE "HELP" TO SEE THE COMMANDS.
TRY THE SAMPLES: LED, GUESS, MEMO, PRIMES
lrex:/$ upper < /home/readme.txt > /home/big.txt
lrex:/$ head -n 1 /home/big.txt
WELCOME TO LREXOS.
lrex:/$ upper nosuch
upper: No such file or directory
```

リダイレクトとパイプは、シェルが用意します。アプリは、標準入力（FD 0）から読み、標準出力（FD 1）へ書くだけです。

## 3. アプリの形

### 3.1 約束

| 項目 | 約束 |
|---|---|
| 入口 | `int main(int argc, char **argv)`。`argv[0]` は打った名前、`argv[argc]` は `NULL`。引数を使わないなら `int main(void)` |
| 終わり方 | `main` の `return` か `exit(n)`。終了コードは下の 8 ビット（0〜255）。成功は 0。シェルは、終了コードを表示しません |
| 誤り | 関数は、負の数（エラー番号の符号を変えたもの）を返します。`errno` はありません。`if (result < 0)` で見分けます |
| エラーの文 | `lrx_perror("名前", result)` で、`名前: 文` を標準エラー（FD 2）に出します |
| 出力 | `lrx_write_all` を使うと、短い書き込みの続きを書き、失敗の種類も分かります。`puts`・`putchar` は手軽ですが、失敗の種類が分かりません |
| 後始末 | 開いたままのファイルは、アプリが終わると OS が閉じます。ただし、そのときの失敗は分かりません。書いたファイルは、自分で `close` して結果を確かめます。標準出力（FD 1）も、改行で終わらないものを書くことがあるなら、最後に `close` します（`upper` の形。改行の無い最後の行を `/dev/led` に書いたときの誤りは、`close` が返します） |

迷ったら、[apps/hello/hello.c](../apps/hello/hello.c) を写して始めてください（アプリのひな形を兼ねています）。

### 3.2 2 つ目の例: ディレクトリと数

ディレクトリの中のファイルの数と、大きさの合計を出します。ディレクトリの読み方、32 ビットの数、数の表示の例です。作り方と置き方は、2.2・2.3 と同じです。

```c
/* apps/total/total.c: ディレクトリの中のファイルの数と、大きさの合計を出す */
#include <lrexos.h>
#include <stdlib.h>
#include <string.h>

#define STDOUT_FD 1

static lrx_dirent_t entry; /* 大きなものは static に置く（スタックは 1 KiB） */

/* 「<前の文><数>」と改行を出す。0 か、負のエラー番号を返す */
static int put_line(const char *label, unsigned long value)
{
    char digits[12]; /* 10 進の 10 文字までと NUL で 11 バイト。改行の分を 1 つ足す */
    int  length = lrx_format_dec(digits, value);
    int  result = lrx_write_all(STDOUT_FD, label, strlen(label));
    if (result == 0) {
        digits[length] = '\n';
        result = lrx_write_all(STDOUT_FD, digits, (size_t)length + 1);
    }
    return result;
}

int main(int argc, char **argv)
{
    unsigned long bytes = 0;
    unsigned int  files = 0;
    int fd     = opendir(argc > 1 ? argv[1] : ".");
    int result = fd;
    if (fd >= 0) {
        while ((result = readdir(fd, &entry)) > 0) { /* 1 件読むと 1、終わりは 0 */
            if (entry.type == LRX_TYPE_FILE) {
                files++;
                bytes += entry.size;
            }
        }
    }
    if (result == 0) {
        result = put_line("files: ", files);
    }
    if (result == 0) {
        result = put_line("bytes: ", bytes);
    }
    if (result < 0) {
        lrx_perror("total", result);
        return EXIT_FAILURE;
    }
    return EXIT_SUCCESS;
}
```

```console
lrex:/$ total /home
files: 1
bytes: 94
lrex:/$ echo hello > /home/a.txt
lrex:/$ cd /home
lrex:/home$ total
files: 2
bytes: 100
lrex:/home$ total a.txt
total: Not a directory
```

ほかの例は、リポジトリの中にあります。

| ソース | 見どころ |
|---|---|
| [commands/cat.c](../commands/cat.c) | ファイルを順に写す。`close` の誤りまで見る |
| [commands/head.c](../commands/head.c) | 引数の数を `lrx_parse_dec` で読む |
| [commands/hexdump.c](../commands/hexdump.c) | 16 進の表示 |
| [apps/led/led.c](../apps/led/led.c) | `/dev/led` に書く。`write` を呼ぶたびに、Ctrl-C を受ける |
| [apps/guess/guess.c](../apps/guess/guess.c) | キーボードから答えを読む |
| [apps/memo/memo.c](../apps/memo/memo.c) | ファイルの終わりに足す（`O_APPEND`） |

## 4. 使える関数

ヘッダは 4 つです。ここに無い標準の C の関数（`printf`・`malloc`・`fopen` など）はありません。

| ヘッダ | 関数 |
|---|---|
| `<lrexos.h>`（システムコール） | `open`・`close`・`read`・`write`・`stat`・`unlink`・`mkdir`・`opendir`・`readdir`・`closedir`・`uname`・`exit` |
| `<lrexos.h>`（そのほか） | `lrx_write_all`・`lrx_strerror`・`lrx_perror`・`lrx_format_dec`・`lrx_format_hex`・`lrx_parse_dec`・`lrx_syscall` |
| `<stdio.h>` | `putchar`・`puts` |
| `<string.h>` | `strlen`・`strcmp`・`strncmp`・`strcpy`・`strchr`・`memcpy`・`memset`・`memcmp` |
| `<stdlib.h>` | `exit`、`EXIT_SUCCESS`・`EXIT_FAILURE` |

よく間違える点です。引数と戻り値の全体は [syscall.md](syscall.md) の 3 章と 7 章にあります。

| 関数 | 気をつけること |
|---|---|
| `open` | フラグは `O_READ`・`O_WRITE`・`O_CREATE`・`O_TRUNC`・`O_APPEND`。新しく書くなら `O_WRITE \| O_CREATE \| O_TRUNC`、足すなら `O_WRITE \| O_CREATE \| O_APPEND`。書いているファイルは、ほかから開けません（`Resource busy`） |
| `read` | 終わりは 0。キーボードからは、1 回に多くても 1 行を、改行（`\n`）を付けて返します。行の先頭の Ctrl-D は 0 です |
| `write` | 求めた長さより短く書けることがあります。`lrx_write_all` なら、全部書くか、負のエラー番号を返します |
| `stat`・`opendir`・`readdir`・`uname` | POSIX の同じ名前の関数とは、引数と戻り値の形が違います |
| `lrx_format_dec` | バッファは 11 バイト以上 |
| `lrx_parse_dec` | 数字だけの文字列を受けます。符号や空白があると `-EINVAL` です |

デバイスは、ファイルと同じに開きます: `/dev/led`（10 進の数と改行を書く）、`/dev/dip`（読むと 10 進の数と改行）、`/dev/null`、`/dev/tty`。I/O ポートには直接触らないでください。OS の手順と食い違い、後のファイルの操作が失敗します。

## 5. 制約

### 5.1 メモリ

アプリは、いつも `0x0100` に読み込まれます。

```text
0x0100  コード・定数・変数の初期値（イメージ）
        変数（BSS。OS が 0 で埋め、初期値のあるものは、始まる前にイメージから写す）
        （使わない）
        スタック（0x9F00 から下へ伸びる。1,024 バイト）
0x9F00  引数（256 バイト）
0xA000  ここから上は OS
```

| 制約 | どうするか |
|---|---|
| イメージ・BSS・スタックの合計は 40,448 バイトまで | 超えると、ビルドが失敗します（6.1 の表）。この大きさは、OS の版が上がっても小さくなりません。v1.0 で読み込めるアプリは、後の版の OS でも、作り直さずに読み込めます（[abi-z80.md](abi-z80.md) の `AB-10`）。引数とスタックの番地は変わることがあるので、渡された `argv` を使い、`0x9F00` をアプリに書かないでください |
| スタックは 1,024 バイト。あふれは調べません。あふれると、変数やコードが壊れます | 大きな配列と構造体は `static` に置きます。深い再帰を避けます |
| 動的なメモリ確保（`malloc`）はありません | 上限を決めて、`static` の配列に置きます |
| メモリの保護はありません。範囲の外に書くと、OS が壊れることがあります | おかしくなったら、画面の **Reset** で戻ります。ファイルは残ります |
| 初期値つきの変数は、初期値と変数の 2 か所を使います | 書き換えない大きな表は `const` にします |

### 5.2 計算と C

| 制約 | どうするか |
|---|---|
| `int` は 16 ビット（−32,768〜32,767）、`char` は符号なし | 大きな数は `unsigned long`（32 ビット） |
| 32 ビットの掛け算・割り算・余りはありません（リンクが失敗します） | 足し算・引き算・比較・シフトは使えます。10 進の表示は `lrx_format_dec` |
| `float`・`double`・`long long` はありません | 整数で計算します |
| 警告は、誤りとして扱います | 使わない引数があれば `int main(void)` にするか、`(void)argc; (void)argv;` と書きます |
| SDCC 4.6.0 が誤ったコードを出す `for` の形があります。数えるだけの変数を、変数の値から定数まで数える形です（[abi-z80.md](abi-z80.md) の `AB-09`） | `while` で書きます。`make check` が見つけます |

### 5.3 動き

| 制約 | どうするか |
|---|---|
| 同時に動くアプリは 1 つ。パイプは、前の段が終わってから次の段が動きます | 終わらないアプリを、パイプの前の段に置かないでください |
| Ctrl-C は、システムコールを呼んだときと、キーボードを待つ間だけ効きます。アプリでは受け取れません | 長い計算や、時間をかせぐ繰り返しの中で、ときどきシステムコールを呼びます（長さ 0 の `write` でも効きます）。サンプルアプリは、4 MHz で 0.5 秒より間を空けません |
| 1 つのアプリが同時に開けるのは、標準入出力の 3 つを含めて 8 個 | 使い終わったら `close` します |
| 引数は、名前を含めて 16 個まで。1 行は 127 文字まで | 長い入力は、ファイルか標準入力から読みます |
| CPU は 4 MHz の Z80 です。1 バイトずつ `read`・`write` すると、とても遅くなります | 512 バイトほどのバッファでまとめて読み書きします |

### 5.4 ファイルと履歴

- **書き込みは、途中までで終わることがあります。** 空きが足りないと、`write` は書けた分の長さを返し、次の `write` が `-ENOSPC` を返します。書けた所までは、ファイルに残ります。`O_TRUNC` で開いた時点で、元の中身は無くなっています。失敗したら元に戻す、という仕組みは OS にありません。失いたくない中身は、先に別の名前で全部書いてから、元のファイルに写します。写す途中で止まっても、別の名前のほうに全部残ります。
- **ファイルはページの中だけにあります。** ページを閉じる・読み直す・モードを切り替えると、無くなります。残すには、**ファイル** のパネルの **Export** を押します。自動では保存しません（[manual.md](manual.md) の 8.4）。
- Z80-Lens の実行の履歴は、最後の 500,000 命令です。4 MHz で約 1 秒です。**履歴をさかのぼっても、ファイルは巻き戻りません**（[manual.md](manual.md) の 8.6）。

## 6. うまくいかないとき

### 6.1 ビルドの誤り

SDCC 4.6.0 で実際に出た文です。

| 出る文 | 原因 | 直し方 |
|---|---|---|
| `Undefined Global __mullong referenced by module …`（`__divulong`・`__modulong` なども） | 32 ビットの掛け算・割り算・余り | 5.2 |
| `Undefined Global ___fsmul …`（`___sint2fs` なども） | `float`・`double` | 整数にする |
| `error 112: function 'printf' implicit declaration` | 無い関数を呼んでいるか、`#include` が足りない | 4 章の関数を使う |
| `error 85: in function main unreferenced function parameter : 'argc'` | 使わない引数 | 5.2 |
| `lrx-builder: size: load + image + bss + stack is 0x…, more than 0x9F00` | 大きすぎる | 配列を小さくする。ファイルを少しずつ読む |
| `make check` の `check-loops` の誤り | 5.2 の `for` の形 | `while` にする |

### 6.2 動かしたときの誤り

| 様子 | 原因 |
|---|---|
| `upper: No such file or directory`（アプリを打ったとき） | `/bin` に無いか、名前が違います（`upper.lrx` のまま置いた、など）。`ls /bin` で見ます。アプリ自身が、入力のファイルを開けないときも、同じ文を出します |
| `upper: Exec format error` | LRX ではないファイルを置いたか、ファイルが途中で切れています |
| `upper: Out of memory` | イメージ・BSS・スタックが、アプリの領域に入りません（この手順で作ったものなら、ビルドのときに分かります） |
| `unexpected rst at 0x…` と出て止まる | 暴走しました。範囲の外への書き込みか、スタックのあふれを疑います。**Reset** で戻ります |
| 何も出ずに戻らない | Ctrl-C を押します。止まらなければ **Reset** です |

### 6.3 中を見る

Z80-Lens では、アプリの 1 命令ずつの動きを見られます。

1. 調べたい関数や変数の番地を、記号の一覧で調べます。C の名前の前に `_` が付きます。`static` のものは、一覧に出ません。調べる間だけ、`static` を外してください。

   `grep ' _main ' build/link/bin/upper.noi`

2. 変数なら、**ウォッチポイント** にその番地を足します。書き込まれたところで止まります。
3. 関数なら、アプリを動かしてすぐに **Pause** し、**検索** で **PC（番地）** にその番地を入れて、**前を探す** を押します。その関数を最後に呼んだところへ移ります。
4. **Step Back** と **Step** で、前後の命令を見ます。

履歴は約 1 秒しか残りません。長く動くアプリでは、ウォッチポイントのほうが確かです。

## 7. リポジトリに足すとき

自分の写し（fork など）に、アプリを足して残すときの手順です。

1. `make check` を通します。警告の設定と、5.2 の `for` の形を調べます。
2. `npm test` で、全体のテストを動かします。用意は [README.ja.md](../README.ja.md) の「ビルドとテスト」にあります。
3. 次の 4 つのテストは、`/bin` の一覧を決まった値と比べているので、アプリを足すと失敗します。一覧に、足したアプリの名前を加えてください。

   | テスト | 直すところ |
   |---|---|
   | [tests/tools/build.test.ts](../tests/tools/build.test.ts)・[tests/tools/fs-image.test.ts](../tests/tools/fs-image.test.ts) | 初期 FS のファイルの一覧 |
   | [tests/z80/rootfs.test.ts](../tests/z80/rootfs.test.ts) | `ls /bin` の出力 |
   | [tests/z80/manual.test.ts](../tests/z80/manual.test.ts) | [manual.md](manual.md) の 4.2 の `ls /bin \| wc` の例 |

4. アプリのテストを書くなら、[tests/z80/samples.test.ts](../tests/z80/samples.test.ts) が手本です。シェルに行を打ち、出力・終了コード・ファイルの中身を比べます。

## 変更履歴

| 版 | 日付 | 内容 |
|---|---|---|
| 0.1 | 2026-12-22 | 初版（Phase 6 Step 4。`architecture.md` の AD-41） |
| 0.2 | 2026-12-22 | Codex の最終レビュー（`architecture.md` 付録 B.41 の 6D）を反映した。`upper` が標準出力を閉じて失敗を確かめる形（2.1・3.1）、初めに打つ行と、入力待ちの終わり方（2.3・2.4）、メモリの図の変数（5.1） |
| 0.3 | 2026-12-22 | Codex の差分のレビュー（`architecture.md` 付録 B.42）を反映した。`.lrx` を付けたまま置いたときの読み替えを `total` にも書き（2.4・3.2）、マニュアルの節の書き方を、テストが確かめる形にそろえた（7 章） |
| 0.4 | 2026-12-22 | 使える大きさと、後の版でも読み込めることが、ABI v1 の約束になったこと（5.1。`abi-z80.md` の AB-10）と、書き込みが途中で終わったときに残るもの（5.4）を足した（`architecture.md` 付録 B.43） |
