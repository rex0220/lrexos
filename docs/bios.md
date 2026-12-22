# BIOS / BSP 仕様

版 0.17（Phase 6 Step 2: テスト用の FS のファイルの大きさと、コンソールの出力の置き場所）　2026-12-22

## 0. この文書について

- 本書は、LrexOS の **BIOS の API**（共通のカーネルが、ボードと CPU に固有の部分を呼ぶための C の関数）の正本とする。宣言は `include/lrexos/bios.h` に置く。
- 読む人: 共通のカーネル（`kernel/`・`fs/`・`shell/`）を書く人、Z80-Lens 用の BIOS（`boards/z80-lens/`・`arch/z80/`）を書く人、ホストのテスト用の BIOS（`tests/host/`）を書く人。
- 満たす要件: BSP-01〜BSP-06、PLT-02、PLT-03、BOOT-02、BOOT-04、CON-01、CON-05、DEV-02、DEV-03、ERR-02、FS-06、SYS-04、TST-01。
- 関連する文書: 全体の構成は `architecture.md`（1.3 のモジュール、3 章の流れ）、HostFS のポートの手順は `hostfs-protocol.md`（6 章がゲスト側の手順）。レジスタの約束は `abi-z80.md`、エラー番号の値の表は `syscall.md` が持つ。
- 本書で決めた判断には `BD-番号` を付け、第 10 章にまとめた。

## 1. 位置づけと原則

```text
共通のカーネル（kernel/・fs/・shell/）
    │  bios.h の関数だけを呼ぶ（ポート・SDCC の拡張を知らない）
    ▼
BIOS  ├─ boards/z80-lens/  コンソール・LED・DIP・HostFS（ポートの手順）
      └─ arch/z80/         再起動・停止（CPU の命令）
```

- 共通の部分は `bios.h` と自分たちのヘッダだけを include する。ポートの番号（`boards/z80-lens/board.h`）は BIOS の中だけで使う。（要件 BSP-01、architecture.md AD-01）
- BIOS は、下から上を呼ばない（カーネルの関数を呼ばない。コールバックも受け取らない）。
- BIOS は割り込みを使わず、有効にもしない。関数は再入しない（OS は 1 つの流れだけで動く）。（要件 PLT-02）
- BIOS の関数は、渡されたポインタを呼び出しの後まで持たない。
- 起動の入口・RST の入口・スタックの切り替え・`program_start` / `program_exit`・アプリの領域の記号（`app_area`）も CPU に固有の部分（BSP）だが、BIOS の API ではないので `architecture.md` の 2〜3 章（AD-27）と `abi-z80.md` の 6 章が決める。`program_start` / `program_exit` は C から呼ぶが、アプリへ飛び、アプリから戻る入口で、「下から上を呼ばない」の決まり（下）に当てはまらないので、`bios.h` ではなく `kernel/kernel.h` に宣言する（`kmain` と同じ扱い）。本書は、それ以外の、C から呼ぶ関数を扱う。

### 1.1 型と戻り値の約束

- 引数と戻り値には固定幅の整数型（`uint8_t`・`uint16_t`・`int16_t`・`uint32_t`）を使う。`int` は使わない。（要件 BSP-05）
- **BD-01** 失敗することがある関数は `int16_t` を返す。0 以上は成功（値に意味があれば、その値）、負の値は LrexOS のエラー番号の符号を変えたもの（例: `-ENOENT`）とする。失敗しない関数は、`void` か、必要な値を返す（`uint8_t`。`bios_info` は、定数の構造体へのポインタ）。
- カーネルは、BIOS が返した負の値をそのまま上へ返してよい（システムコールの戻り値と同じ形）。HostFS のポートの値（STATUS・ERROR）は、BIOS の外に出さない。（要件 ERR-02）
- 構造体の中身は、名前の付いたメンバーで読み書きする。BIOS とカーネルの間では、構造体のバイトの並びを前提にしない（どちらも同じコンパイラで作る C の中の受け渡し）。HostFS の記録（バイトの並びが決まっている）から構造体への詰め替えは、BIOS が 1 バイトずつ行う。

### 1.2 計画書の API 案との違い

（計画 8.2・8.3 の案を、Phase 0 の試作と `hostfs-protocol.md` に合わせて確定した）

| 計画書の案 | 本書 | 理由 |
|---|---|---|
| `int` の戻り値と `int handle` | `int16_t` の戻り値、`uint8_t handle` | 固定幅の型（BSP-05）。ハンドルは 0〜15 |
| `bios_console_read`・`write`・`ready` | `bios_console_getc`・`putc`・`rx_ready` と、`break`・`cancel` | 待つかどうかと Break の扱いを名前で分けた（BD-03、BD-04） |
| `FsStat`・`FsEntry` | `bios_stat_t`・`bios_dirent_t` | 名前の付け方をそろえた |
| （無い） | `bios_init`・`bios_info`・`bios_reboot`・`bios_halt`・`bios_led_write`・`bios_dip_read`・`bios_fs_connect` | 初期化・起動の表示・デバイス・HostFS への接続に要る |
| `bios_fs_seek`・`rename`・`rmdir` | 宣言はするが、v1.0 は `-ENOSYS` を返すだけ | 要件 BSP-02（BD-08） |

## 2. 型と定数

（`include/lrexos/bios.h`。エラー番号は `include/lrexos/errno.h`、結果の構造体の型は `include/lrexos/types.h`）

```c
#include <lrexos/types.h>

/* ファイルとディレクトリの種類（HostFS の値と同じ） */
#define BIOS_TYPE_FILE 1
#define BIOS_TYPE_DIR  2

/* bios_fs_open の mode（ビットの組み合わせ。HostFS の OPEN の値と同じ） */
#define BIOS_O_READ   0x01
#define BIOS_O_WRITE  0x02
#define BIOS_O_CREATE 0x04
#define BIOS_O_TRUNC  0x08
#define BIOS_O_APPEND 0x10

#define BIOS_NAME_MAX 63   /* 名前の最大のバイト数（NUL を除く） */
#define BIOS_PATH_MAX 127  /* パスの最大のバイト数（NUL を除く） */
#define BIOS_IO_MAX   32767 /* read / write の 1 回の最大の長さ */

/* stat と readdir の結果は、LrexOS の構造体（syscall.md 2.3）と同じ型（BD-09） */
typedef lrx_stat_t   bios_stat_t;   /* type は BIOS_TYPE_FILE か BIOS_TYPE_DIR。size はディレクトリなら 0 */
typedef lrx_dirent_t bios_dirent_t; /* 上と同じ 2 つと、NUL で終わる name（最大 BIOS_NAME_MAX バイト） */

typedef struct {
    const char *board;      /* 例: "Z80-Lens"（起動の表示の Platform） */
    const char *cpu;        /* 例: "Z80"（起動の表示の CPU） */
    const char *machine;    /* 例: "z80"（uname の CPU の名前） */
    const char *storage;    /* 例: "HostFS"（起動の表示の Storage） */
    uint16_t    memory_kib; /* 例: 64 */
} bios_info_t;
```

- **BD-09** `stat` と `readdir` の結果の構造体は、LrexOS の構造体（`lrx_stat_t`・`lrx_dirent_t`。`syscall.md` 2.3）と同じ型にする（Phase 2 Step 3 で決めた）。メンバーの並びと値（種類の 1・2）は、もともと同じである。カーネルの `k_stat`・`k_readdir` は、受けた結果の場所を、写さずにそのまま BIOS に渡す（Phase 3 からも、アプリの場所ではなく、システムコールの層の作業の場所。`architecture.md` AD-27）。BIOS は、成功したときだけ結果を書く（6.3）。
  - 理由: 写すための作業の構造体（最大 69 B）と、写すコードが要らない（写していた試しの `fs/fs.c` は、`/` の `stat` を含めて SDCC で 286 B だった。実測）。
- **BD-02** 種類と `mode` の値は、HostFS のプロトコルの値と同じにする（BIOS が値を変えずに渡せる）。アプリに見せる `open` のフラグと `stat` の種類の値は `syscall.md` が決める（同じ値にすることを勧める）。`/dev` のデバイスの種類は BIOS には無い（カーネルのデバイス表が答える）。
- `BIOS_NAME_MAX`・`BIOS_PATH_MAX` は要件 FS-02 の値、`BIOS_IO_MAX` は要件 SYS-04 の値と同じにする。値の正本は要件で、ヘッダの間でずれないことをホストのテストで確かめる。

## 3. 初期化・情報・再起動

```c
void               bios_init(void);
const bios_info_t *bios_info(void);
void               bios_reboot(void);  /* 戻らない */
void               bios_halt(void);    /* 戻らない */
```

| 関数 | 動き |
|---|---|
| `bios_init` | コンソールを使える状態にする。Z80-Lens では、UART の Break のフラグを消す（制御に `0x02`）。受信 FIFO は消さない。カーネルは起動の最初に 1 回だけ呼ぶ。HostFS には触らない（`bios_fs_connect` が行う） |
| `bios_info` | ボードと CPU の名前、メモリの大きさを返す。返す構造体と文字列は変わらない定数で、呼ぶたびに同じ番地を返す |
| `bios_reboot` | OS を起動し直す。Z80 では `0x0000` へ飛ぶ（`arch/z80/head.s`）。起動のコードが SP と変数を初期化するので、呼ぶ前の後始末は要らない。HostFS のハンドルは、起動の中の `bios_fs_connect` が RESET で閉じる（要件 BOOT-04） |
| `bios_halt` | CPU を止める（`DI` の後、`HALT` を繰り返す）。戻るには Z80-Lens の Reset が要る。予期しない RST の捕捉（architecture.md AD-04）が使う。カーネルは、続けると壊れる内部の誤りを見つけたときだけ使う |

- 起動の表示の文は、カーネル（`kernel/main.c`）が `bios_info` の値から組み立てる（architecture.md 3.7）。ボードと CPU の名前を共通の部分に書かないための関数である。
- `bios_info` は 1 つの関数で 5 つの値を返す（値ごとに関数を作るより、コードが小さい）。

## 4. コンソール

（要件 CON-01、CON-05。Z80-Lens では UART。ポートは `0x00` がデータ、`0x01` が状態と制御）

```c
uint8_t bios_console_rx_ready(void);
uint8_t bios_console_getc(void);
void    bios_console_putc(uint8_t c);
uint8_t bios_console_break(void);
void    bios_console_cancel(void);
```

| 関数 | 動き | Z80-Lens での実装 |
|---|---|---|
| `bios_console_rx_ready` | 読める文字があれば 1、無ければ 0。待たない。状態を変えない | 状態の bit 0（RX_READY） |
| `bios_console_getc` | 受信した文字を 1 つ取り出して返す。**待たない**。読める文字が無いときに呼んだ場合の値は決めない（カーネルは、先に `rx_ready` が 1 であることを確かめる） | データのポートを読む |
| `bios_console_putc` | 1 バイトを送る。送れるようになるまで待つ。値を変えない（改行の変換はしない） | 状態の bit 1（TX_READY）を待ってから、データのポートに書く |
| `bios_console_break` | Break（Ctrl-C）が来ていれば 1、無ければ 0。フラグを消さない。状態を変えない | 状態の bit 2（BREAK） |
| `bios_console_cancel` | Break のフラグを消し、受信してまだ読んでいない文字をすべて捨てる | 制御に `0x03`（受信 FIFO を空にする `0x01` と、Break を消す `0x02`）を 1 回書く |

- **BD-03** BIOS は入力を待たない。待つ繰り返しはカーネルの tty（`kernel/tty.c`）が持ち、繰り返しの中で `bios_console_break` と `bios_console_rx_ready` を見る。理由は 3 つある。
  1. 待っている間に Ctrl-C を見つけられる（要件 CON-05 の「tty の入力を待っている間」）。
  2. Z80 の実行テストが、`bios_console_rx_ready` の入口にブレークポイントを置き、受信 FIFO が空なら「OS が入力を待っている」と判断できる（architecture.md 6.1）。
  3. ホストのテスト用の BIOS が、用意した入力を使い切ったことを 1 か所で検出できる（8 章）。
- **BD-04** Break の確認（`break`）と後始末（`cancel`）を分ける。カーネルは、Ctrl-C を扱うと決めたときにだけ `cancel` を呼ぶ（architecture.md 3.6）。`cancel` は Break が来ていないときに呼んでもよい（そのときも受信の文字を捨てる）。
- 改行の変換（LF → CR LF）、エコー、行の編集、Ctrl-D、`0x03` の文字の扱いは、カーネルの tty が行う（共通の部分。要件 CON-02〜CON-04）。BIOS は 1 バイトをそのまま運ぶ。
- Z80-Lens の UART は、いつでも送れる（TX_READY が常に 1）。それでも `putc` は TX_READY を見る（ほかのボードへ移すときに、同じ形で書けるように。要件 BSP-06）。

## 5. LED と DIP スイッチ

（要件 DEV-02、DEV-03。Z80-Lens では LED が `0x10`、DIP スイッチが `0x11`）

```c
void    bios_led_write(uint8_t value);
uint8_t bios_dip_read(void);
```

- `bios_led_write` は 8 ビットの値をそのまま LED に出す。`bios_dip_read` は DIP スイッチの今の値を読む。どちらも失敗しない。
- 10 進の文字列との変換、書きかけの数字の保持、読み出しの位置の管理は、カーネルのデバイス表（`kernel/device.c`）が行う（共通の部分）。
- 7 セグメント LED は、v1.0 の LrexOS は使わない（要件 PLT-04）。BIOS の関数を作らない。

## 6. ファイルのバックエンド

（要件 BSP-02〜BSP-04。v1.0 のバックエンドは HostFS だけ。手順は `hostfs-protocol.md` の 6 章）

```c
int16_t bios_fs_connect(uint16_t *version);

int16_t bios_fs_open(const char *path, uint8_t mode);
int16_t bios_fs_close(uint8_t handle);
int16_t bios_fs_read(uint8_t handle, uint8_t *buf, uint16_t len);
int16_t bios_fs_write(uint8_t handle, const uint8_t *buf, uint16_t len);
int16_t bios_fs_stat(const char *path, bios_stat_t *st);
int16_t bios_fs_unlink(const char *path);
int16_t bios_fs_mkdir(const char *path);
int16_t bios_fs_opendir(const char *path);
int16_t bios_fs_readdir(uint8_t handle, bios_dirent_t *ent);
int16_t bios_fs_closedir(uint8_t handle);

/* v1.0 では実装しない。常に -ENOSYS を返す */
int16_t bios_fs_seek(uint8_t handle, uint32_t offset);
int16_t bios_fs_rename(const char *old_path, const char *new_path);
int16_t bios_fs_rmdir(const char *path);
```

### 6.1 共通の約束

- **パス**: NUL で終わる、正規化した絶対パス（`fs/path.c` が作る。1〜127 バイト）。BIOS は長さを数えて、そのまま HostFS へ送る。カレントディレクトリ・`.`・`..`・`/dev` を知らない。
  - BIOS は、送る前に長さだけを確かめる。0 なら `-EINVAL`、127 を超えたら `-ENAMETOOLONG` を返し、HostFS には何も送らない（カーネルが守るので、普通は起きない。HostFS の入力のバッファを超えないための守り）。
  - そのほかのパスの形は、HostFS が検査する（hostfs-protocol.md 3.3）。
- **ハンドル**: HostFS が返した 0〜15 の値。BIOS は表を持たず、そのまま HostFS へ渡す。不正なハンドルは HostFS が `EBADF` にする。FD との対応はカーネルが持つ（architecture.md 4.1）。
- **バッファ**: `buf` は RAM のどこでもよい（ローダーは、アプリの領域へ直接読む）。BIOS は番地を検査しない（アプリから来た番地の検査は、システムコールの入口が行う。要件 SYS-03）。
- **接続していないとき**: `bios_fs_connect` が成功していなければ、`bios_fs_connect` を除く `bios_fs_*` は、ポートに触らずに `-EIO` を返す（実装しない 3 つは `-ENOSYS`）。（要件 BOOT-02）
- **検査の順**（要件 ERR-05）: (1) 実装しない操作は `-ENOSYS`、(2) 接続していなければ `-EIO`、(3) 長さの引数（`len` が `BIOS_IO_MAX` を超える、パスの長さ）、(4) HostFS のコマンド（HostFS の検査の順。hostfs-protocol.md 4.0）、(5) 返った値の検査（6.4）。

### 6.2 接続

`int16_t bios_fs_connect(uint16_t *version)`

カーネルは、起動のたびに 1 回呼ぶ（architecture.md 3.1）。

1. RESET を送る（すべてのハンドルを閉じ、バッファとレジスタを初期化する）。
2. STATUS を読む。`0x00` でなければ、HostFS が無い（未接続のポートは `0xFF`）。`*version = 0` として `-EIO` を返す。
3. GET_VERSION を送る。STATUS が `0x00` でなければ、`*version = 0` として `-EIO` を返す。
4. ARGUMENT の下位 16 ビットを `*version` に入れる。1 なら接続した状態にして 0 を返す。1 でなければ `-EIO` を返す（`*version` は読んだ値のまま）。
   - 読んだ値が 0 のときは、`-EIO` と `*version = 0` になり、「HostFS が無い」と同じ答えになる。版 0 は、プロトコルが予約していて、HostFS は返さない（hostfs-protocol.md HP-15）。STATUS が `0x00` でも、HostFS ではないデバイスとして扱う。

- **BD-05** RESET を先に送る。`reboot` の直前に転送が途中で終わっていると、入力のバッファに残りがあり、GET_VERSION が PROTOCOL で失敗するためである（RESET は残りがあっても必ず成功する。hostfs-protocol.md HP-12）。RESET（`0x01`）と GET_VERSION（`0x02`）の番号と動きは、版を確かめる前に使うので、将来の版でも変えない（hostfs-protocol.md 4.3）。
- カーネルは、戻り値と `*version` から起動の表示を決める（0 と 1 なら `HostFS (protocol 1)`、`-EIO` と 0 なら `none (HostFS not found)`、`-EIO` と 0 以外なら `none (HostFS protocol <n> not supported)`。architecture.md 3.7）。
- 失敗した後も OS は動く。`bios_fs_connect` をやり直すのは、次の起動のときだけとする。

### 6.3 各操作

| 関数 | 成功の戻り値 | HostFS のコマンド | 補足 |
|---|---|---|---|
| `bios_fs_open` | ハンドル（0〜15） | OPEN | `mode` は `BIOS_O_*` の組み合わせ。組み合わせの誤りは HostFS が `EINVAL` にする。書くために開かれているファイルを開くとき、開いているファイルを `BIOS_O_WRITE` の付いた `mode` で開くときは `-EBUSY`（hostfs-protocol.md HP-04）。返った大きさ（ARGUMENT）は使わない（ローダーは、開いた後に STAT で大きさを取り直す。`executable-format.md` EF-11） |
| `bios_fs_close` | 0 | CLOSE | |
| `bios_fs_read` | 読めたバイト数（0 = ファイルの終わり） | READ（256 B ずつ） | 6.5 |
| `bios_fs_write` | 書けたバイト数 | WRITE（256 B ずつ） | 6.5 |
| `bios_fs_stat` | 0（`*st` に結果） | STAT | 失敗したときは `*st` を変えない |
| `bios_fs_unlink` | 0 | UNLINK | ファイルを消す。開いているファイルは `-EBUSY` |
| `bios_fs_mkdir` | 0 | MKDIR | |
| `bios_fs_opendir` | ハンドル（0〜15） | OPENDIR | |
| `bios_fs_readdir` | 1（`*ent` に 1 件）、0（一覧の終わり） | READDIR | 終わりと失敗のときは `*ent` を変えない。名前は NUL で終える |
| `bios_fs_closedir` | 0 | CLOSEDIR | |
| `bios_fs_seek`・`rename`・`rmdir` | — | 送らない | 常に `-ENOSYS`（BD-08） |

- 各コマンドの前に、使うレジスタ（HANDLE・LENGTH の 2 バイト・ARGUMENT の 4 バイト）を毎回すべて書く（HostFS のレジスタは前の値を保つので、書かないと古い値が残る。OPEN は ARGUMENT の上位が 0 でないと `EINVAL` になる）。
- 失敗の値は、HostFS のエラーの表（hostfs-protocol.md 5 章）のとおり。BIOS は、6.4 の変換だけを行う。

### 6.4 エラーの変換と、返った値の検査

（要件 ERR-02、hostfs-protocol.md 6.1）

| HostFS の答え | BIOS の戻り値 |
|---|---|
| STATUS = `0x00` | 成功（下の検査へ） |
| STATUS = `0x01`、ERROR が `0x01`〜`0x7F` | ERROR の値の符号を変えたもの（HostFS のコードは LrexOS のエラー番号と同じ値） |
| STATUS = `0x01`、ERROR が `0x00` か `0x80` 以上 | `-EIO` |
| STATUS がそのほか（`0xFF` を含む） | `-EIO` |

成功の後、BIOS は返った値が約束の範囲にあるかを確かめ、外れていたら `-EIO` を返す（HostFS の不具合で、OS のメモリを壊さないため）。

| 操作 | 確かめること |
|---|---|
| OPEN・OPENDIR | HANDLE が 0〜15 |
| READ | 返った LENGTH が、求めた長さ以下（超えていたら DATA を読まない） |
| WRITE | 返った LENGTH が、1 以上で、送った長さ以下（HostFS は、1 バイトも受け取れないときは ENOSPC で失敗する。成功で 0 は約束の外。hostfs-protocol.md 4.6） |
| STAT | 返った LENGTH がちょうど 5、種類が 1 か 2 |
| READDIR | 返った LENGTH が 0（終わり）か、6〜68（5 + 名前 1〜63）。LENGTH が 0 のときは、DATA を読まず、種類も確かめずに、一覧の終わりを返す。6〜68 のときは、種類が 1 か 2 |

- **BD-06** STAT と READDIR の記録は、まず先頭の 5 バイト（種類と大きさ）をスタックの上の小さなバッファへ読み、READDIR では残り（名前）を `ent->name` へ直接読む（DATA は順に読めるので、`INIR` を 2 回に分けられる）。68 バイトの作業用のバッファを持たない。検査で外れた場合も、返った LENGTH の分は読まず、次のコマンドに任せる（出力のバッファは次のコマンドで空になる。hostfs-protocol.md 3.2）。

### 6.5 read と write

（要件 BSP-03、FS-06、SYS-04。hostfs-protocol.md 6.2、HP-11）

- `len` が 0 なら、HostFS に何も送らずに 0 を返す（HostFS は長さ 0 の READ・WRITE を PROTOCOL にするため。このとき、ハンドルの検査も行われない）。
- `len` が `BIOS_IO_MAX`（32,767）を超えたら、何も送らずに `-EINVAL` を返す（戻り値が 16 ビットの符号付きのため）。
- 256 バイトを超える分は、256 バイトずつのコマンドに分ける。データは `INIR` / `OTIR` で運ぶ（`boards/z80-lens/hostfs_xfer.s`。長さ 256 は B = 0、長さ 0 では実行しない）。
- 止める条件:
  - READ: 返った長さが 0（ファイルの終わり）か、求めた長さより短い。
  - WRITE: 返った長さが、送った長さより短い（容量の上限）。
- **BD-07** 分けたコマンドの途中で失敗したとき（HostFS のエラーも、6.4 の検査の `-EIO` も）は、それまでの合計が 1 以上なら **合計を返し**、0 のときだけエラーを返す（hostfs-protocol.md HP-11）。例: 空きが 256 バイトのときに 512 バイトを書くと、256 を返す。次の `bios_fs_write` が `-ENOSPC` を返す。
- カーネルは、戻り値が求めた長さより短いことを、エラーとして扱わない。短くなるのは、普通は、読み出しではファイルの終わり、書き込みでは容量の不足のときだが、途中の失敗（BD-07）でも短くなる。戻り値だけでは、理由を決められない。続けるかどうかは呼ぶ側が決める。
- `len` が 1 以上の `bios_fs_write` は、1 以上の値か、負の値を返す（0 を返さない。6.4 の WRITE の検査による）。

### 6.6 実装しない操作

- **BD-08** `bios_fs_seek`・`bios_fs_rename`・`bios_fs_rmdir` は、宣言し、`-ENOSYS` を返すだけの関数として実装する（要件 BSP-02 の「実装しない操作は ENOSYS で明示的に拒否する」）。HostFS には何も送らない。v1.0 のカーネルに呼ぶところは無い（システムコールに `lseek`・`rename`・`rmdir` が無い）。3 つ合わせて十数バイトのコードで、後の版で中身を足すときに API の形を変えずに済む。使わない引数は、本体に `(void)引数;` と書いて、警告（SDCC の warning 85）を出さない（`abi-z80.md` 8.2）。

## 7. Z80-Lens 用の実装

（`boards/z80-lens/` と `arch/z80/`。architecture.md 1.3）

| ファイル | 中身 |
|---|---|
| `boards/z80-lens/board.h` | ポートの番号と、状態・制御のビット（UART `0x00`・`0x01`、LED `0x10`、DIP `0x11`、HostFS `0x40`〜`0x49`）、HostFS のコマンドの番号 |
| `boards/z80-lens/console.c` | `bios_init`・`bios_console_*`（`__sfr` でポートを読む） |
| `boards/z80-lens/devices.c` | `bios_info`・`bios_led_write`・`bios_dip_read` |
| `boards/z80-lens/hostfs.c` | `bios_fs_*`（6 章）。接続したかどうかの印（1 バイト）だけを変数に持つ |
| `boards/z80-lens/hostfs_xfer.s` | DATA とメモリの間の `INIR` / `OTIR`（BIOS の中だけで使う。`bios.h` に宣言せず、`hostfs.c` が宣言する）。1 回の長さは 0〜256（256 は B = 0、0 では実行しない）。256 を超える分は、`hostfs.c` がコマンドごとに分ける（6.5） |
| `arch/z80/head.s` | `bios_reboot`・`bios_halt` |

- SDCC の拡張（`__sfr __at`）とアセンブラは、この表のファイルだけで使う（architecture.md AD-01）。
- BIOS の関数は、SDCC の呼び出しの約束（`abi-z80.md`）に従う普通の C の関数とする。IX を守る。
- BIOS が使う OS のスタックは小さく保つ（大きな作業用のバッファを持たない。BD-06）。使用量は、OS のスタックの検査（architecture.md AD-03）に含めて測る。
- Phase 1 は、Z80-Lens の `cpm` モードのボードで動かす（architecture.md 6.1）。UART・LED・DIP のポートは同じで、`0x40`〜`0x4F` は未接続（`0xFF`）なので、`bios_fs_connect` は「HostFS が無い」と答える。Phase 1 の BIOS は、コンソール・デバイス・初期化・再起動と、`bios_fs_connect`（6.2 の全体）を実装する。`bios_fs_connect` の「ある」と「版が合わない」の道は、RESET と GET_VERSION だけに答える試験用のデバイスを取り付けて確かめる（architecture.md 6.1）。`bios_fs_connect` のほかの `bios_fs_*` は、`bios.h` に宣言だけを置き、Phase 2 で実装する（Phase 1 では、どこからも呼ばない）。
- Phase 2 で、`bios_fs_*` の全体と `hostfs_xfer.s` を実装した。Phase 2 からは、Z80-Lens の `lrexos` モードのボードで、本物の HostFS（Z80-Lens の `src/hostfs/`）とつないで動かす（architecture.md 6.1）。
- `hostfs.c` の中の分け方（選んだ点）: パスを取るコマンド（OPEN・STAT・UNLINK・MKDIR・OPENDIR）は、接続とパスの長さの検査（ポートに触らない）→ LENGTH → OPEN だけ ARGUMENT の 4 バイト → `OTIR` でパス → COMMAND の 1 つの道を通る。ハンドルだけを取るコマンド（CLOSE・READDIR・CLOSEDIR）は、HANDLE → COMMAND。結果の変換（6.4 の上の表）も 1 か所に置く。

## 8. ホストのテスト用の BIOS

（要件 BSP-04、BSP-05、TST-01。`tests/host/`）

- 共通の部分をホストの C コンパイラでテストするときは、同じ `bios.h` を満たすテスト用の BIOS をリンクする。関数のポインタの表や、実行時の切り替え（VFS）は作らない。差し替えはリンクで行う。
- テスト用の BIOS の中身:

| 部分 | 中身 |
|---|---|
| コンソール | 用意した入力の列を順に返し、出力を記録する。Break を、入力の列の決めた位置で立てられる。テストの関数の中から、その時に立てることもできる（Phase 4 Step 2 から。アプリの代わりの関数が、パイプの段の最中の Ctrl-C を起こす。`architecture.md` 6.1）。入力は、打った順のかたまりで用意する。受信が空で Break も無いときに `rx_ready` が呼ばれたら、次のかたまりを届ける（遅れて届く文字を作れる）。かたまりを使い切った後も待ち続けたら、`longjmp` でテストへ戻る（カーネルの待つ繰り返しが止まらなくなるのを防ぐ）。テストは、待つはずの場面なら合格、そうでなければ失敗にする |
| LED・DIP | 書いた値を記録し、決めた値を返す |
| ファイル | メモリの上の小さな FS。テストで使う操作と、エラー（`ENOENT`・`EEXIST`・`ENOTDIR`・`EISDIR`・`EBADF`・`EMFILE`・`ENOSPC`・`EBUSY`）を返せる。決めた回数の後に、決めたエラーや短い読み書きを返す仕掛けを持つ |
| 接続 | `bios_fs_connect` が、テストが決めた結果（接続できた・無い・版が合わない）と版を返す。既定は「無い」 |
| 再起動・停止 | テストへ戻る（`longjmp`）。戻った理由（入力を待ち続けた・再起動・停止）を、`setjmp` の値で区別できる |
| プログラムの実行（Phase 3 から。BIOS の API ではないが、CPU に固有の入口の代わりとして、ここに置く） | アプリの領域の配列 `app_area`（`0x0100`〜`0x9FFF` のちょうどの大きさ。共通の部分は、結果を 1 バイトずつ書くので、余りは要らない。`architecture.md` AD-27）。`program_start` は、テストが決めた C の関数（アプリの代わり）を、`argc` と `argv` の番地で呼ぶ。その関数が戻ったら、戻り値の下位 8 ビットを返す（`main` の `RET` と同じ）。`program_exit` は、`longjmp` で `program_start` へ戻り、渡された値を返させる（`architecture.md` 6.1、AD-27） |

- ファイルの部分（Phase 2 で足した）:
  - 中身: ルートと、空の `/dev` から始まる（Z80-Lens のテストの初期 FS と同じ）。ファイルとディレクトリは合わせて 32 個、1 つのファイルは 66,112（`0x10240`）バイト（LRX の最大の `32 + 65,535` バイトが入り、大きさの下の 3 バイトがどれも 0 でない。`stat` と `readdir` が大きさのどのバイトも正しく書くことを確かめるため。Phase 6 Step 2 から。Phase 3 は 65,600 バイト、Phase 2 は 2,048 バイト）、ハンドルは 16 個まで。テストは、ファイルとディレクトリをホストの側から作り、中身とハンドルの数を読める。
  - 操作: `bios_fs_open`（モードの 5 ビット。同じファイルは「読むだけをいくつか」か「書くのを 1 つ」。要件 FS-09）・`close`・`read`・`write`（位置から。`O_APPEND` は末尾から。書けたときだけ位置を進める。失敗したコマンドはハンドルの表を変えない。`hostfs-protocol.md` 4.0）・`stat`・`unlink`・`mkdir`・`opendir`（開いた時点の一覧を、名前のバイト順で）・`readdir`・`closedir`。`seek`・`rename`・`rmdir` は `-ENOSYS`。
  - 接続: `bios_test_set_storage` で決めた結果が負（既定）なら、ファイルの関数は、どれも `-EIO` を返す（Z80-Lens 用の BIOS が、接続できていないときと同じ）。`bios_fs_connect` は、本物の RESET と同じく、すべてのハンドルを閉じる（ファイルの木は残す。6.2。起動のやり直しで、CLOSE に失敗して残ったハンドルが閉じることを確かめられる）。
  - 仕掛け: ①決めたコマンドの、決めた回数の後の 1 回に、決めた結果を返す（中身もハンドルも変えない。CLOSE で返させると、ハンドルが残る）。②1 回の `read`・`write` で動かす長さの上限（短い読み書き）。③FS の全体で書けるバイト数の上限（超える分は短い書き込み、1 バイトも書けなければ `-ENOSPC`）。
  - 記録: コマンドごとの呼ばれた回数（`/dev` のパスが HostFS に渡らないことを確かめる）と、開いているハンドルの数。
- テスト用のファイルの部分は、HostFS の完全な写しにはしない。HostFS そのものの動きは Z80-Lens のテストが、BIOS と HostFS の組み合わせは Z80 の実行テストが確かめる（architecture.md 6.1）。ホストのテストは、カーネルが BIOS の戻り値を正しく扱うこと（短い読み書き、エラーの伝わり方、後始末）を確かめる。

## 9. テストの観点

| 観点 | 種類 | 中身 |
|---|---|---|
| コンソール | Z80 | 起動の表示とプロンプト、入力のエコー、`rx_ready` での入力待ちの検出、Ctrl-C の 4 つの場合（先に打った文字がある・後に打つ・FIFO が満杯・続けて 2 回。architecture.md 3.6） |
| LED・DIP | Z80 | `/dev/led` に書いた値が LED に出る、DIP の値が `/dev/dip` から読める |
| 接続 | Z80 | HostFS がある（版 1）・無い（HostFS をつながないボード）・版が合わない（試験用のデバイス）の 3 つで、起動の表示とファイルの操作の結果（`EIO`）が合う。版 0 と答えるデバイスは、「無い」と同じ表示になる。転送の途中で `reboot` しても接続できる（BD-05） |
| 転送 | Z80 | 長さ 0・1・255・256・257・512・32,767・32,768 の read と write。短い READ、ファイルの終わり、`INIR` / `OTIR` の B = 0（hostfs-protocol.md 11 章） |
| 分けた転送 | Z80 | 空きが 255・256・257 バイトのときの 512 バイトの書き込みで、書けた合計が返る（BD-07） |
| エラーの変換 | Z80 | 6.4 の表の各行。試験用のデバイスで、範囲の外の値（HANDLE が 16、READ の長さが求めた長さより長い、WRITE の長さが 0・送った長さより長い、STAT の長さが 5 でない、READDIR の長さが 69、種類が 3、ERROR が `0x80`）を返させ、`-EIO` になり、OS のメモリが壊れないこと |
| レジスタの書き忘れ | Z80 | 前のコマンドの ARGUMENT・LENGTH が残っていても、次のコマンドが正しく動く（OPEN の後の OPEN、READ の後の STAT など） |
| 実装しない操作 | Z80・ホスト | `bios_fs_seek`・`rename`・`rmdir` が `-ENOSYS` を返し、HostFS のコマンドの数が増えない |
| 共通の部分 | ホスト | テスト用の BIOS で、短い読み書き・エラー・Break を起こし、カーネルの扱いを確かめる（8 章） |
| 定数 | ホスト | `BIOS_NAME_MAX`・`BIOS_PATH_MAX`・`BIOS_IO_MAX`・`BIOS_O_*`・`BIOS_TYPE_*` が、要件とプロトコルの値と合う |

- Z80 の BIOS の単体のテストは、試作（`prototypes/phase0/tests/xfer.test.ts`。Phase 1 で消した。git の履歴にある。`architecture.md` 0 章）と同じく、`bios_*` を、テストから `.noi` の番地で直接呼んで行う。試作は試験用のプログラムをビルドしたが、Phase 2 からは、OS のイメージそのものの `bios_*` を、OS が入力を待っている間に呼ぶ（architecture.md 6.1 の「関数を直接呼ぶ」。OS に試験用のコードを足さない）。
- 試験の相手は 2 つ: 本物の HostFS（`lrexos` モードのボード）と、答えを決められる試験用のデバイス（`cpm` モードのボード。HostFS が返さない値と、レジスタの書き忘れを確かめる）。試験用のデバイスは、入力のバッファのあふれ（257 バイト目から）と、GET_VERSION の前に残った入力を、本物と同じに PROTOCOL にする（`hostfs-protocol.md` 3.1・4.0。接続の手順の誤りを、答えを決めたテストでも見逃さないため）。ほかの入力の検査（LENGTH と入力のバイト数の一致など）はしない。それは、本物の HostFS とのテストで確かめる。

## 10. 判断の一覧

| ID | 判断 | 理由 |
|---|---|---|
| BD-01 | 失敗することがある関数は `int16_t` を返し、負の値をエラー番号の符号を変えたものにする | システムコールの戻り値と同じ形で、カーネルがそのまま上へ返せる |
| BD-02 | 種類と `mode` の値を HostFS のプロトコルの値と同じにする | BIOS が値を変えずに渡せる。観察しやすい |
| BD-03 | BIOS は入力を待たない。待つ繰り返しはカーネルの tty が持つ | 待つ間に Ctrl-C を見られる。テストが入力待ちを検出できる |
| BD-04 | Break の確認と後始末を別の関数にする | 確認だけでは状態を変えない。後始末は、受信の文字を捨てるのと Break を消すのを 1 回で行う |
| BD-05 | 接続では RESET を先に送り、その後に版を確かめる | 転送の途中で再起動しても、残った入力で版の確認が失敗しない |
| BD-06 | STAT と READDIR の記録を 2 回に分けて読み、名前は行き先へ直接読む | 68 バイトの作業用のバッファを持たず、OS のスタックと変数を小さく保つ |
| BD-07 | 分けた転送の途中で失敗したら、それまでの合計が 1 以上なら合計を返す | 書けた長さを失わない（要件 FS-06、SYS-04） |
| BD-08 | `seek`・`rename`・`rmdir` は宣言し、`-ENOSYS` を返すだけにする | 要件 BSP-02。後の版で API の形を変えずに中身を足せる |
| BD-09 | `stat` と `readdir` の結果の構造体を、LrexOS の構造体と同じ型にする | カーネルが結果を写さずに済み、コードとスタックが小さい |

## 変更履歴

| 版 | 日付 | 内容 |
|---|---|---|
| 0.1 | 2026-12-18 | 要件 0.7・architecture.md 0.5・hostfs-protocol.md 0.5 から作成（Codex 設計レビュー前） |
| 0.2 | 2026-12-18 | Codex 設計レビュー（architecture.md 付録 B.6）の指摘を反映した。失敗しない関数の戻り値の書き方（BD-01）、WRITE の返った長さの検査を 1 以上にした（6.4）、短い読み書きの理由の書き方（6.5）、開いているファイルを空にして開く場合の `-EBUSY`（6.3）、使わない引数の書き方（6.6） |
| 0.3 | 2026-12-18 | Codex 再レビュー（architecture.md 付録 B.7）に合わせ、`bios_fs_open` の `-EBUSY` の条件を、プロトコル HP-04 の新しい決まり（書き手は 1 つだけ）に直した（6.3） |
| 0.4 | 2026-12-19 | Codex 再レビュー（2 回目。architecture.md 付録 B.8）の指摘を反映した。READDIR の返った長さが 0 のときは、種類を確かめないことを書いた（6.4）。API は変えていない |
| 0.5 | 2026-12-19 | Phase 1 で実装する範囲を直した。`bios_fs_connect` は 6.2 の全体を実装し、「ある」と「版が合わない」の道を試験用のデバイスで確かめる（7 章）。テスト用の BIOS のコンソールの入力の届け方と、入力を使い切ったときの戻り方を書いた（8 章）。API は変えていない |
| 0.6 | 2026-12-19 | テスト用の BIOS に、接続の結果を決める部分と、テストへ戻った理由の区別を足した（8 章）。API は変えていない |
| 0.7 | 2026-12-19 | 試作のフォルダーを消したことに合わせて、試作のパスに注を足した（9 章）。API は変えていない |
| 0.8 | 2026-12-19 | Phase 1 のコードレビュー（architecture.md 付録 B.10）の指摘を反映した。接続で版 0 を読んだときの答えを書いた（6.2）。テストの観点に、版 0 のデバイスを足した（9 章）。API は変えていない |
| 0.9 | 2026-12-20 | Phase 2 Step 2 で、`bios_fs_*` の全体と `hostfs_xfer.s` を実装した（7 章。`hostfs_xfer.s` の 1 回の長さは 0〜256、`hostfs.c` の中の分け方）。Z80 の BIOS のテストは、OS のイメージの `bios_*` をテストから直接呼ぶ形にした（9 章。試作は試験用のプログラムを作っていた）。「HostFS が無い」ボードの書き方を直した（9 章）。API は変えていない |
| 0.10 | 2026-12-20 | Phase 2 Step 3 で、`bios_stat_t`・`bios_dirent_t` を、LrexOS の構造体（`include/lrexos/types.h`）と同じ型にした（2 章、BD-09。並びと値は変わらない）。テスト用の BIOS にファイルの部分を足した（8 章。中身の大きさ、操作、接続、仕掛け、記録） |
| 0.11 | 2026-12-20 | Phase 2 のコードレビュー（`architecture.md` 付録 B.20）の指摘を反映した。テスト用の BIOS の `write` は、書けたときだけ位置を進め、`bios_fs_connect` はすべてのハンドルを閉じる（8 章）。試験用のデバイスが、入力の決まりを本物と同じに確かめる（9 章）。API は変えていない |
| 0.12 | 2026-12-20 | Phase 2 のコードの再レビュー（`architecture.md` 付録 B.21）の指摘を反映した。試験用のデバイスが確かめる入力の決まりを、あふれと GET_VERSION の前の入力の 2 つに限ると書いた（9 章）。API は変えていない |
| 0.13 | 2026-12-20 | Phase 3 Step 1 で、`program_start` / `program_exit` と `app_area` を `kernel/kernel.h` に宣言することと、その理由を書いた（1 章）。テスト用の BIOS に、プログラムの実行の代わりを足した（8 章）。API は変えていない |
| 0.14 | 2026-12-20 | Phase 3 Step 2 で、テスト用の FS の 1 つのファイルの大きさを 65,600 バイトにした（ローダーの検査の境界を、ホストのテストで確かめるため。8 章）。API は変えていない |
| 0.15 | 2026-12-20 | Phase 3 のコードレビュー（`architecture.md` の付録 B.22。L1-M01）で、`k_stat`・`k_readdir` は受け取った場所をそのまま BIOS に渡し、Phase 3 からはそれがシステムコールの作業の場所であることを書いた（BD-09）。テスト用の BIOS のアプリの領域を、`0x0100`〜`0x9FFF` ちょうど（余白なし）にした（8 章）。API は変えていない |
| 0.16 | 2026-12-20 | Phase 4 Step 2 で、テスト用の BIOS のコンソールに、テストの関数の中から、その時に Break を立てる仕掛け（`bios_test_break_now`）を足した（パイプの段の最中の Ctrl-C。8 章）。API は変えていない |
| 0.17 | 2026-12-22 | Phase 6 Step 2 で、テスト用の FS の 1 つのファイルの大きさを 66,112 バイトにした（大きさの下の 3 バイトがどれも 0 でないファイルを作れる。8 章）。コンソールの出力をためる大きさも、でたらめな入力のテストに合わせて広げた。API は変えていない |
