# LrexOS の読み方と変え方

版 0.5（v1.0.0 の後。大きさの約束と、ほかのボードのポート）　2026-12-22

## 0. この文書について

- LrexOS の中を読む人、変える人のための案内です。C を読める人を読み手にしています。Z80 のアセンブラは、読めなくても 2 章までは進めます。
- 動きの正本は設計書です。この文書は、どこから読むか、どこを変えるかを示します。食い違ったら、この文書を直します（[architecture.md](architecture.md) の `AD-41`）。
- アプリを書くだけなら、[app-guide.md](app-guide.md) で足ります。
- 5 章の変更（`diff` の枠）は、テスト（[tests/z80/guide.test.ts](../tests/z80/guide.test.ts)）が、この文書から取り出して、リポジトリの写しに当て、作って動かしています。2 章などに出るファイルと関数の名前が実在することも、確かめています。

## 1. 全体をつかむ

LrexOS は、64 KiB のメモリだけで動く、1 度に 1 つのアプリを動かす OS です。割り込みもタスクの切り替えもありません。上から下へ順に追えば、動きが分かります。

| 層 | 場所 | 受け持つこと |
|---|---|---|
| アプリ・外部コマンド | [apps/](../apps/)・[commands/](../commands/) | `ls`・`cat` など。OS とは別にビルドした実行形式（LRX） |
| libc | [libc/](../libc/) | システムコールの包みと、小さな関数 |
| ── システムコール（`RST 08h`）── | | ここから下が OS のイメージ |
| シェル | [shell/](../shell/) | 行を読んで分け、コマンドを動かす |
| カーネル | [kernel/](../kernel/)・[fs/](../fs/) | FD・パス・デバイス・アプリの読み込み・システムコール |
| ── BIOS の API（`bios_*`）── | [include/lrexos/bios.h](../include/lrexos/bios.h) | ここから上は、CPU とボードを知らない |
| ボードと CPU | [boards/z80-lens/](../boards/z80-lens/)・[arch/z80/](../arch/z80/) | I/O ポート、起動、スタックの切り替え |

- 上の層は、下の層だけを呼びます。
- シェルは OS の一部です。システムコールを使わず、カーネルの関数（`k_open` など）を直接呼びます。
- ファイルの実体は、OS の中にはありません。ボードの先の **HostFS**（Z80-Lens が持つファイルの装置）にあり、OS は I/O ポートで頼みます。

## 2. 読む順

`cat /home/readme.txt` と打ってから、文字が出て次のプロンプトに戻るまでを、順に追います。OS の全体は、C が約 2,500 行、アセンブラが約 270 行です（v1.0.0。コメントを含む）。

### 2.1 起動からプロンプトまで

| 順 | 場所 | すること |
|---:|---|---|
| 1 | [arch/z80/head.s](../arch/z80/head.s) の `boot` | `0x0000` から飛んで来る。スタックを決め、変数を 0 で埋め、`kmain` を呼ぶ |
| 2 | [kernel/main.c](../kernel/main.c) の `kmain` | ボードと HostFS をそろえ、起動の表示を出し、シェルに入る。戻らない |
| 3 | [shell/shell.c](../shell/shell.c) の `shell_run` | プロンプトを出し、1 行を読み、実行する。これを繰り返す |
| 4 | [kernel/tty.c](../kernel/tty.c) の `tty_read_line` | キーボードの 1 行を受ける。エコー、文字の削除、Ctrl-C もここ |

### 2.2 1 行を実行する

| 順 | 場所 | すること |
|---:|---|---|
| 5 | [shell/parse.c](../shell/parse.c) の `parse_line` | 行を、引数・リダイレクト・パイプの段に分ける |
| 6 | [shell/shell.c](../shell/shell.c) の `pipeline_run`・`redirect_apply`・`stage_setup` | FD 0〜2 を控え、リダイレクトとパイプのファイルを FD に置く |
| 7 | [shell/shell.c](../shell/shell.c) の `run_command` | 組み込みコマンドか、`/bin` の外部コマンドかを決める |
| 8 | [shell/builtins.c](../shell/builtins.c) の `builtin_run` | 組み込みコマンド（`help`・`cd`・`pwd`・`echo`・`reboot`） |
| 9 | [kernel/program.c](../kernel/program.c) の `program_run`・`load`・`place_args` | LRX を検査して `0x0100` に読み込み、引数を置く |
| 10 | [arch/z80/syscall.s](../arch/z80/syscall.s) の `_program_start` | OS のスタックの位置を覚え、アプリへ飛ぶ |

### 2.3 アプリからカーネルへ

| 順 | 場所 | すること |
|---:|---|---|
| 11 | [commands/cat.c](../commands/cat.c) の `main` | `open`・`read`・`lrx_write_all` を呼ぶ |
| 12 | [libc/src/read.c](../libc/src/read.c) の `read`、[libc/arch/z80/syscall.s](../libc/arch/z80/syscall.s) の `_lrx_syscall` | 番号と引数を 7 バイトの並びにして渡し、`RST 08h` を実行する |
| 13 | [arch/z80/syscall.s](../arch/z80/syscall.s) の `syscall_entry` | OS のスタックに切り替える |
| 14 | [kernel/syscall.c](../kernel/syscall.c) の `syscall_dispatch` | Ctrl-C を見て、番地を検査し、番号で振り分ける |
| 15 | [kernel/fd.c](../kernel/fd.c) の `k_open`・`k_read`・`k_write` | FD の表を見て、ファイル・デバイス・画面へ振り分ける |
| 16 | [fs/path.c](../fs/path.c) の `path_resolve`、[kernel/device.c](../kernel/device.c) の `dev_path` | パスを絶対パスにする。`/dev` の中かを見分ける |
| 17 | [boards/z80-lens/hostfs.c](../boards/z80-lens/hostfs.c) の `bios_fs_open`・`bios_fs_read` | HostFS のポートに命令を書き、結果を受ける |
| 18 | [boards/z80-lens/hostfs_xfer.s](../boards/z80-lens/hostfs_xfer.s) | データを 256 バイトまでずつ、`INIR`・`OTIR` で写す |

### 2.4 終わり

| 順 | 場所 | すること |
|---:|---|---|
| 19 | [arch/z80/syscall.s](../arch/z80/syscall.s) の `main_returned`・`_program_exit` | スタックを OS に戻し、終了コードを持って `program_run` の呼び出し元へ帰る |
| 20 | [kernel/fd.c](../kernel/fd.c) の `command_cleanup` | 開いたままのファイルを閉じ、FD 0〜2 を戻す |

読むときの手がかりです。

- 関数の名前の前置きで、場所が分かります: `k_` はカーネル、`tty_` は画面とキーボード、`dev_` は `/dev`、`bios_` はボードと CPU、`lrx_` は libc。
- 誤りは、どこでも負の数（エラー番号の符号を変えたもの）で返ります。
- コメントの `AD-23` や `SH-07` は、設計の判断と要件の番号です。[architecture.md](architecture.md)・[requirements.md](requirements.md) などを、番号で検索すると、理由が読めます。

| 知りたいこと | 文書 |
|---|---|
| OS が満たすこと | [requirements.md](requirements.md) |
| 全体の設計、メモリの配置、動作の流れ | [architecture.md](architecture.md) の 1〜4 章 |
| システムコールと libc | [syscall.md](syscall.md) |
| BIOS の API | [bios.md](bios.md) |
| Z80 の呼び出しの約束、SDCC の癖 | [abi-z80.md](abi-z80.md) |
| 実行形式 LRX | [executable-format.md](executable-format.md) |
| HostFS のポートと FS イメージ | [hostfs-protocol.md](hostfs-protocol.md) |

## 3. メモリの配置

| 番地 | 大きさ | 中身 | 決めている所 |
|---|---:|---|---|
| `0x0000`〜`0x00FF` | 256 B | 入口の表（起動、`RST 08h`） | [arch/z80/head.s](../arch/z80/head.s) |
| `0x0100`〜`0x9FFF` | 39.75 KiB | アプリ。`0x9F00` からの 256 B は引数 | [kernel/kernel.h](../kernel/kernel.h) の `K_APP_START`・`K_APP_ARGS` |
| `0xA000`〜`0xEFFF` | 20 KiB | OS のコードと定数 | [Makefile](../Makefile) の `OS_CODE_LOC` |
| `0xF000`〜`0xFBFF` | 3 KiB | OS の変数 | [Makefile](../Makefile) の `OS_DATA_LOC` |
| `0xFC00`〜`0xFFFF` | 1 KiB | OS のスタック（上から下へ） | [arch/z80/head.s](../arch/z80/head.s) の `KSTACK_TOP` |

この配置から来る制約です。

| 制約 | 中身 |
|---|---|
| アプリの領域は動かせない | `0x0100`〜`0x9FFF` は、アプリとの約束（ABI v1）です。変えると、今までのアプリが動きません |
| アプリに 40,448 B を残す | イメージ・BSS・スタックに使える大きさも、アプリとの約束です（[abi-z80.md](abi-z80.md) の `AB-10`）。引数の領域を 256 B より広げると、上限いっぱいのアプリを読み込めなくなります |
| OS の大きさに上限がある | コード 20 KiB、変数 3 KiB、合計 24 KiB。超えると `make` が失敗します。16 KiB を超えると警告が出ます。今の大きさは、`make` が `build/size.txt` に書きます |
| OS のスタックは 1 KiB | アプリが動いている間のシステムコールも、このスタックを使います。テストは、768 B を超えたら失敗します。実測は、`npm test` が `build/stack.txt` に書きます |
| 動的なメモリ確保は無い | 表とバッファは、大きさの決まった `static` の変数です |
| メモリの保護は無い | アプリは OS を壊せます。OS が検査するのは、読み込む大きさと、システムコールに渡された番地だけです |

## 4. 動いているところを見る

Z80-Lens では、動いている OS を止めて、1 命令ずつ前後に動かせます。ソースと突き合わせるには、記号の一覧（`build/lrexos.noi`）を使います。C の名前の前に `_` が付きます。`static` の関数と変数は、一覧に出ません。

```sh
grep -E ' _(path_cwd|syscall_dispatch) ' build/lrexos.noi
```

公開しているページの OS の一覧は、[Z80-Lens のリポジトリ](https://github.com/rex0220/z80-lens/blob/main/os/lrexos/lrexos.noi) にあります。番地は、版によって変わります。

| 見たいもの | やり方 |
|---|---|
| `cd` が、カレントディレクトリを書き換えるところ | **ウォッチポイント** に `_path_cwd` の番地を足し、**Run** して `cd /home` と打つ。書き込んだ命令で止まる |
| 最後のシステムコール | コマンドを打って、終わったらすぐに **Pause**。**検索** で **PC（番地）** に `_syscall_dispatch` の番地を入れ、**前を探す** |
| 呼び出しの重なり | 止めた所で、**スタック** のパネルを見る。`0xA000`〜`0xEFFF` の値は、OS のコードへの戻り先であることが多い |
| 変数の中身 | **メモリ** のパネルで、番地か、領域の名前（**OS の変数とバッファ** など）を選ぶ |

履歴の制約です。

- 履歴は、最後の 500,000 命令です。OS は、入力を待つ間も動き続けるので、4 MHz では約 1 秒で押し出されます。プロンプトで待っていると、前のコマンドは消えます。
- 履歴をさかのぼっても、**ファイルは巻き戻りません**。過去の位置では、OS が見ていたファイルと、パネルのファイルが違うことがあります。
- 過去の位置から、違う続きを実行することはできません。最新の位置へ戻ってから動かします。
- OS の側で守ることは無く、どれも Z80-Lens の決まりです（[architecture.md](architecture.md) の 7.1 と 9 章）。

## 5. 変えてみる

版を出す組み込みコマンド `ver` を足します。1 つのファイルの 5 行です。

### 5.1 変える

```diff
--- a/shell/builtins.c
+++ b/shell/builtins.c
@@ -8,6 +8,7 @@
 #include "shell.h"
 
 #include <lrexos/errno.h>
+#include <lrexos/version.h>
 
 /* その版で使えるものだけを載せる（docs/architecture.md の AD-19）。 */
 static const char help_text[] =
@@ -17,6 +18,7 @@ static const char help_text[] =
     "  pwd             print the current directory\n"
     "  echo [arg...]   print the arguments\n"
     "  reboot          restart the OS\n"
+    "  ver             print the version\n"
     "External commands (in /bin):\n"
     "  ls [-1] [path]   cat [file...]   cp src dst   rm file...\n"
     "  mkdir dir...   uname   hello [arg...]\n"
@@ -104,5 +106,8 @@ int16_t builtin_run(uint8_t argc, char *const argv[])
         kernel_reboot(); /* 戻らない */
         return 0;
     }
+    if (k_streq(name, "ver")) {
+        return shell_write(1, "LrexOS v" LREXOS_VERSION "\n");
+    }
     return BUILTIN_NONE;
 }
```

出力を `shell_write(1, …)` で FD 1 に書くので、リダイレクトとパイプは、何もしなくても効きます。

```console
lrex:/$ ver
LrexOS v1.0.0
lrex:/$ ver > /home/version.txt
lrex:/$ cat /home/version.txt | wc
      1       2      14
```

### 5.2 作って確かめる

```sh
make            # 作る。大きさと配置も検査する
make check      # 書き方の決まりを検査する
make test-host  # カーネルとシェルを、パソコンの C コンパイラで試す
npm test        # Z80 で動かして試す（初めの 1 回は、先に npm install）
```

`npm test` には、Z80-Lens の作業コピーが要ります。用意は [README.ja.md](../README.ja.md) の「ビルドとテスト」にあります。

この変更では、`make test-host` と `npm test` のいくつかが失敗します。`help` の出力を、決まった文と比べているからです。動きを変えたら、テストと、その例も合わせて直します。

| 直すところ | 中身 |
|---|---|
| [tests/host/test_shell.c](../tests/host/test_shell.c) | `help` の文 |
| [tests/z80/shell.test.ts](../tests/z80/shell.test.ts) | `help` の文 |
| [manual.md](manual.md) の 3 章 | `help` の例（テストが、同じ行を打って比べます） |

3 つを直しても、[tests/z80/guide.test.ts](../tests/z80/guide.test.ts) の「OS のガイド」だけは失敗します。このテストは、5.1 の `diff` を今のソースに当てて確かめるので、もう `ver` のあるソースには当てられないためです。練習なら、そのままで構いません（変更を戻せば通ります）。`ver` を残すなら、5.1 と 5.2 の例を、別の変更に書き換えます。

### 5.3 ブラウザーで動かす

公開しているページの OS は、入れ替えられません。Z80-Lens を手元で動かし、そこへ取り込みます。LrexOS と Z80-Lens を、隣どうしに置いてあるとします。

```sh
git commit -a -m "ver を足す"   # 配布物は、コミットした中身から作る
make dist
cd ../z80-lens
npm install
npm run import:lrexos -- ../lrexos/build/dist
npm run dev
```

出た URL に `?mode=lrexos` を付けて開きます（例: `http://localhost:5173/?mode=lrexos`）。Z80-Lens の `os/lrexos/` が変わります。元に戻すには、Z80-Lens で `git restore os/lrexos` を行います。

変えたのが `/bin` のアプリだけなら、取り込みは要りません。公開しているページに、`.lrx` を置けます（[app-guide.md](app-guide.md) の 2.3）。

## 6. 何を足すときに、どこを変えるか

どれも、先に設計書を直し、後でコードを直します（7 章）。

### 6.1 組み込みコマンド

5 章のとおりです。組み込みにするのは、シェルの状態（カレントディレクトリなど）を変えるものか、小さなものだけにします。OS のイメージが大きくなるためです。ほかは、外部コマンドにします。

### 6.2 外部コマンド

1. `commands/<名前>.c` を書きます。Makefile は直しません。書き方は [app-guide.md](app-guide.md) にあります。
2. [shell/builtins.c](../shell/builtins.c) の `help_text` に足します。
3. `/bin` の一覧を比べるテストを直します（[app-guide.md](app-guide.md) の 7 章）。

### 6.3 システムコール

| 変えるところ | 中身 |
|---|---|
| [syscall.md](syscall.md) の 1.2 と 3 章 | 番号、引数、誤りの順。空いている番号は 13 から |
| [include/lrexos/syscall.h](../include/lrexos/syscall.h) の `LRX_SYS_UNAME` の後 | 番号の定数。今の番号は変えない（ABI v1 の約束） |
| [kernel/syscall.c](../kernel/syscall.c) の `arg_kind` | 番地の引数の種類。配列の大きさも変える |
| [kernel/syscall.c](../kernel/syscall.c) の `syscall_dispatch` | 番号の上限の検査と、`switch`。今の `default` は `uname` なので、`case` に直してから足す |
| [libc/src/](../libc/src/)・[libc/include/lrexos.h](../libc/include/lrexos.h) | 包みの関数。1 つのファイルに 1 つ |
| [tests/host/libc_names.h](../tests/host/libc_names.h) | パソコンの C ライブラリと同じ名前なら足す |
| [tests/host/test_syscall.c](../tests/host/test_syscall.c)・[tests/z80/syscall.test.ts](../tests/z80/syscall.test.ts) | テスト |

### 6.4 デバイス（`/dev` の名前）

| 変えるところ | 中身 |
|---|---|
| [syscall.md](syscall.md) の 4 章 | 読み書きの形 |
| [kernel/kernel.h](../kernel/kernel.h) の `DEV_COUNT`・`DEV_TTY` など | デバイスの番号。一覧は名前の順なので、途中に入れると後ろがずれる |
| [kernel/device.c](../kernel/device.c) の `names`・`modes` | 名前と、読む・書くの向き |
| [kernel/device.c](../kernel/device.c) の `dev_read`・`dev_write`・`dev_close` | 動き。最後の `return` が「残りのデバイス」を受け持っているので、その前に足す |
| [include/lrexos/bios.h](../include/lrexos/bios.h)・[boards/z80-lens/devices.c](../boards/z80-lens/devices.c)・[tests/host/bios_test.c](../tests/host/bios_test.c) | 新しい装置に触るとき。BIOS の関数の宣言、本物、テスト用 |

FD ごとに持てる状態は 2 バイトです（[kernel/kernel.h](../kernel/kernel.h) の `dev_state_t`）。

### 6.5 ほかのボードや CPU

v1.0 は、Z80-Lens だけで動きます。**ほかへ移したことは、まだありません。** 分けてある所は、次のとおりです。

| 変えるところ | 中身 |
|---|---|
| `boards/<名前>/` | [include/lrexos/bios.h](../include/lrexos/bios.h) の関数。ポートの番号は、ここだけに書く。仕様は [bios.md](bios.md) |
| `arch/<CPU>/` | 起動、システムコールの入口、`program_start`・`program_exit`、`app_area`、コンパイラの補助関数。仕様は [abi-z80.md](abi-z80.md) の 6 章 |
| [libc/arch/z80/](../libc/arch/z80/) にあたるもの | アプリの入口（`crt0`）、`lrx_syscall`、補助関数 |
| [Makefile](../Makefile) の `ARCH_ASM`・`BOARD_ASM`・`BOARD_C`・`OS_CODE_LOC`・`OS_DATA_LOC` | ソースと番地 |

別のボードに HostFS と同じプロトコルの機器を作るときは、**ポートを、番地の下位 8 ビットだけで選んでください**。HostFS の転送に使う `INIR`・`OTIR` では、番地の上位 8 ビットに B レジスタ（残りの数）が出て、1 バイトごとに変わります。16 ビットで選ぶ作りだと、データが正しく届きません（[hostfs-protocol.md](hostfs-protocol.md) の 2 章）。

同じ Z80 の別のボードなら、変えるのは `boards/` だけで済む見込みです（確かめていません）。別の CPU では、メモリの配置と、アプリの ABI も決め直します。[kernel/](../kernel/)・[fs/](../fs/)・[shell/](../shell/) は、CPU とボードに固有のものを使っていません。`make check` が検査し、`make test-host` がパソコンの上で動かしています。

## 7. 守る決まり

| 決まり | 理由 | 見つける方法 |
|---|---|---|
| 動きを変えるときは、先に設計書を直す | コードと文書が食い違わない | レビュー |
| [kernel/](../kernel/)・[fs/](../fs/)・[shell/](../shell/) では、`bios.h` と自分たちのヘッダだけを使う。ポートの番号と SDCC の拡張を書かない | ほかのボードへ移せる。パソコンで試せる | `make check`（`check-common`） |
| 警告を消さない。`#pragma` を書かない | 誤りを見逃さない | `make`・`make check`（`check-warnings`） |
| 数えるだけの変数を、変数の値から定数まで数える `for` を書かない | SDCC 4.6.0 が、誤ったコードを出す（[abi-z80.md](abi-z80.md) の `AB-09`） | `make check`（`check-loops`） |
| OS では、掛け算・割り算を避ける。定数倍は、シフトと足し算で書く | OS は、掛け算・割り算の補助関数を持たない（[abi-z80.md](abi-z80.md) の `AB-06`） | リンクが失敗する |
| 大きな変数をスタックに置かない | OS のスタックは 1 KiB | `npm test` |
| LRX の検査を厳しくしない。条件を足すときは、ABI の版か形式の版を新しくする | v1.0 で動くアプリは、後の版でも動く、と約束している（[abi-z80.md](abi-z80.md) の `AB-10`） | レビュー。今の境界は、`make test-host` と `npm test` |
| 補助関数を、SDCC のソースから写さない | SDCC のライブラリは、ライセンスが違う | レビュー |

AI の道具で作業するときの決まりは、[CLAUDE.md](../CLAUDE.md) にあります。

## 8. テスト

| テスト | 動かし方 | 中身 | 足す場所 |
|---|---|---|---|
| ホスト | `make test-host` | カーネル・シェル・libc の C を、パソコンで動かす。速く、BIOS の誤りも起こせる | [tests/host/](../tests/host/) |
| ホスト（検査つき） | `make test-host-san` | 同じテストを、配列の外への読み書きなどを見つける検査を付けて動かす | 同じ |
| Z80 | `npm test` | 本物の OS のイメージを、Z80-Lens の中身（画面を除く）で動かす | [tests/z80/](../tests/z80/) |
| 道具 | `npm test` | ビルド、LRX、初期 FS、配布物 | [tests/tools/](../tests/tools/) |

- Z80 のテストは、[tests/z80/machine.ts](../tests/z80/machine.ts) の `LrexMachine` が土台です。`machine.line('ls /')` で 1 行を打ち、次のプロンプトまでの出力を受け取ります。`machine.call('_k_stat', …)` のように、OS の関数を直接呼ぶこともできます。
- 1 つのファイルだけを動かすには、`npx vitest run tests/z80/shell.test.ts` とします。先に `make all test-apps link` が要ります。
- 要件とテストの対応は、[architecture.md](architecture.md) の付録 D にあります。
- ホストで通っても、Z80 で通るとは限りません。`int` の大きさと、コンパイラが違うためです。両方を動かしてください。

## 9. 制約のまとめ

| 制約 | 中身 | 詳しく |
|---|---|---|
| メモリの配置 | アプリは `0x0100`〜`0x9FFF`、OS は 24 KiB まで、スタックは 1 KiB。保護は無い | 3 章、[architecture.md](architecture.md) の 2 章 |
| 履歴 | 最後の 500,000 命令（4 MHz で約 1 秒）。ファイルは巻き戻らない。過去から違う続きを実行できない | 4 章、[manual.md](manual.md) の 8.6 |
| 手動の保存 | ファイルは、ページの中だけにある。残すには **Export**。自動では保存しない | [manual.md](manual.md) の 8.4 |
| 動くもの | アプリは 1 度に 1 つ。並行に動くパイプは無い | [manual.md](manual.md) の 4.2 |
| Ctrl-C | システムコールの入口と、入力を待つ間だけ効く | [syscall.md](syscall.md) の 6 章 |
| ファイル | 1 ファイル 1 MiB、全体で 4 MiB、合わせて 1,024 個まで。名前の変更・ディレクトリの削除・途中からの読み書きは無い | [manual.md](manual.md) の 7 章 |
| 時計 | 時刻を知る方法も、決まった時間だけ待つ方法も無い | [syscall.md](syscall.md) の 8.1 |

## 変更履歴

| 版 | 日付 | 内容 |
|---|---|---|
| 0.1 | 2026-12-22 | 初版（Phase 6 Step 4。`architecture.md` の AD-41） |
| 0.2 | 2026-12-22 | Codex の最終レビュー（`architecture.md` 付録 B.41 の 6D）を反映した。`RST 08h` を実行する所（2.3 の 12）、`ver` を足した後に失敗するガイドのテスト（5.2） |
| 0.3 | 2026-12-22 | Codex の差分のレビュー（`architecture.md` 付録 B.42）を反映した。マニュアルの節の書き方を、テストが確かめる形にそろえた（5.2） |
| 0.4 | 2026-12-22 | v1.0.0 の版にした（行の数の版と、`ver` の例の出力） |
| 0.5 | 2026-12-22 | アプリに残す大きさ（3 章）と、LRX の検査を厳しくしないこと（7 章）の約束（`abi-z80.md` の AB-10）と、別のボードでのポートの選び方（6.5）を足した（`architecture.md` 付録 B.43） |
