# LrexOS 詳細設計書（全体構成）

版 0.16（Phase 1 Step 3、大きさの検査・`make check`・測定の記録）　2026-12-19

## 0. この文書について

- 本書は LrexOS v1.0.0 の **全体の設計の正本** とする。要件は [requirements.md](requirements.md)（以下「要件」）が正本で、本書は要件をどう満たすかを決める。
- 本書が決めること: モジュールの分け方と依存の向き、メモリの配置、起動・実行・システムコール・終了の流れ、FD と HostFS のハンドルの関係、ビルドとテストの構成、2 つのリポジトリの連携、Z80-Lens への要求（Stage 4 の下書き）、Phase ごとの作業、リスク。
- 細部は各設計書が決める: HostFS のプロトコル（`hostfs-protocol.md`）、BIOS の API（`bios.md`）、Z80 の ABI（`abi-z80.md`）、システムコールと libc（`syscall.md`）、LRX（`executable-format.md`）。
- 本書で決めた設計の判断には `AD-番号` を付け、第 13 章にまとめた。要件の ID（`SH-03` など）はそのまま参照する。
- Phase 0 の技術検証の記録は付録 A に置く（試作のフォルダーは Phase 1 で消すため）。

## 1. 全体の構成

### 1.1 層

```text
+---------------------------------------------------------------+
| アプリ・外部コマンド（commands/、apps/）       LRX、0x0100〜  |
+---------------------------------------------------------------+
| 最小 C ライブラリ（libc/）  crt0・RST 08h の呼び出し・文字列   |
+================ システムコール（RST 08h）======================+
| 常駐シェル（shell/）  行の解析・リダイレクト・組み込みコマンド |
|        │ カーネルの内部の API（k_*）を直接呼ぶ（D6）           |
| カーネル（kernel/）  tty・FD・デバイス表・ローダー・振り分け   |
| ファイル（fs/）      パスの正規化・バックエンドの呼び出し       |
+================ BIOS の API（bios_*）==========================+
| ボード（boards/z80-lens/）  UART・LED・DIP・HostFS のポート    |
| CPU（arch/z80/）  0 ページ・起動・RST の入口・スタックの切替   |
+================ Z80 の I/O ポート ==============================+
| Z80-Lens: HostFS デバイス（core）→ HostFS のサービス（hostfs/）|
|           ファイルの木・ハンドル・上限・FS イメージ（JSON）    |
+---------------------------------------------------------------+
```

### 1.2 依存の向き

- 上の層は下の層だけを呼ぶ。逆向きの呼び出し（コールバック）は使わない。
- **共通の部分**（`kernel/`・`fs/`・`shell/`・`include/`）は、`bios_*` の宣言（`include/lrexos/bios.h`）と自分たちのヘッダだけを include する。ボードのヘッダ（ポートの番号）は include しない。（要件 BSP-01、BSP-05）
- Makefile は共通の部分を `-Iinclude` だけでコンパイルし、`boards/` と `arch/` を include のパスに入れない。CI で、共通の部分に `__sfr`・`__at`・`__naked`・`__asm` が無いことを検査する。（AD-01）
  - 検査は `make check-common` が行う（`make check` に含む）。共通の部分のすべてのファイルを、次の 2 つで調べる。
  - SDCC の拡張の語（上の 4 つ）が、語として現れないこと。注釈の中も調べる（注釈にも書かない）。
  - `#include` が、`<stdint.h>`・`<stddef.h>`・`<lrexos/*.h>` と、共通の部分の自分たちのヘッダ（`"kernel.h"`、`"../kernel/kernel.h"` の形）だけであること。`boards/`・`arch/` のヘッダと、標準ライブラリのヘッダ（`<stdio.h>`・`<string.h>` など）は失敗にする。
- シェルはカーネルの内部の API（`k_open`・`k_read`・`program_run` など）を直接呼ぶ。RST 08h を通るのは外部プログラムだけ。（要件 SH-01、D6）
- ホスト側（TypeScript）は、アプリの実行・コマンドの解析・システムコール・FD を代行しない。HostFS はファイルとディレクトリの単位のサービスだけを受け持つ。（要件 GEN-05）

### 1.3 モジュール

| 場所 | モジュール | 受け持つこと |
|---|---|---|
| `arch/z80/` | `head.s` | 0 ページ（入口の表）、起動（DI・SP・変数の初期化）、`reboot` の入口、予期しない RST 38h の捕捉 |
| | `syscall.s` | RST 08h の入口（スタックの切り替え）、`program_start` / `program_exit` |
| | `helpers.s` | SDCC の補助関数（自前。`___sdcc_enter_ix`・`___sdcc_call_iy`・`___memcpy` と、要るなら乗除算） |
| `boards/z80-lens/` | `board.h` | ポートの番号（UART・LED・DIP・HostFS） |
| | `console.c` | `bios_console_*`（UART・Break） |
| | `devices.c` | `bios_led_*`・`bios_dip_*`、ボードの名前（起動の表示） |
| | `hostfs.c`・`hostfs_xfer.s` | `bios_fs_*`（HostFS のポートの手順）、`INIR` / `OTIR` の分割の転送 |
| `kernel/` | `main.c` | 初期化の順序、起動の表示 |
| | `tty.c` | 行の入力（エコー・BS・Ctrl-C・Ctrl-D）、改行の変換 |
| | `klib.c` | カーネルとシェルが使う小さな関数（文字列の長さ、数を 10 進・16 進の文字にする。AD-15） |
| | `device.c` | `/dev` のデバイス表と、各デバイスの読み書き |
| | `fd.c` | FD の表、`k_open` などのファイルの API |
| | `program.c` | LRX の検査と読み込み、引数の配置、実行、後始末 |
| | `syscall.c` | システムコールの振り分け、ポインタの検査、Break の確認 |
| | `error.c` | エラーの英語の文（`include/lrexos/errtext.h` を libc と共有）。`k_strerror` |
| `fs/` | `path.c` | パスの解決と正規化（カレントディレクトリ・`.`・`..`・長さ） |
| | `fs.c` | バックエンド（`bios_fs_*`）の呼び出しの薄い包み、`/dev` との振り分け |
| `shell/` | `parse.c` | コマンド行の分割、引用符、リダイレクトの記号 |
| | `shell.c` | 入力の繰り返し、コマンドの探し方、リダイレクトの付け外し |
| | `builtins.c` | `help`・`cd`・`pwd`・`echo`・`reboot`（Phase 1 は `help`・`echo`・`reboot`） |
| `include/lrexos/` | 共通のヘッダ | エラー番号、システムコールの番号と引数のブロック、LRX のヘッダ、`stat` と `readdir` の構造体、BIOS の API、版 |
| `libc/` | 最小 libc | `crt0`（`libc/arch/z80/`）、システムコールの包み、`string.h`・`stdio.h` の一部、エラーの文 |
| `commands/` | 外部コマンド | `ls`・`cat`・`cp`・`rm`・`mkdir`・`uname` |
| `apps/hello/` | `hello` | あいさつと引数の表示、アプリのひな形 |
| `rootfs/` | 初期 FS のもと | `/home/readme.txt` など（`/bin` はビルドで入れる） |
| `tools/` | 道具 | LRX の生成、FS イメージの生成、大きさの検査、マニフェストの生成 |
| `tests/host/` | ホストの C テスト | 共通の部分をホストの C コンパイラでテストする |
| `tests/z80/` | Z80 の実行テスト | Z80-Lens の core で OS とアプリを動かす（Vitest） |

- **AD-15** カーネルとシェルの内部の宣言は、内部のヘッダ（`kernel/kernel.h`・`shell/shell.h`）に置き、相対パスで include する（例: `#include "../kernel/kernel.h"`）。
  - `include/lrexos/` には、libc・アプリ・道具・BIOS と共有する約束だけを置く。内部の関数（`tty_*`・`k_*`）を、アプリから見える場所に出さない。
  - include のパスは `-Iinclude` のままで足りる（AD-01 を変えない）。
  - 文字列の長さや数の表示のように、複数のモジュールが使う小さな関数は `kernel/klib.c` に集める。乗除算の補助関数を呼ばない書き方にする（10 進は引き算で作る。`abi-z80.md` AB-06）。

### 1.4 リポジトリの配置

```text
lrexos/
├── arch/z80/            # CPU 固有（アセンブラ）
├── boards/z80-lens/     # ボード固有（ポート）
├── kernel/  fs/  shell/ # 共通（C）
├── include/lrexos/      # 共通のヘッダ（カーネルと libc と道具の約束）
├── libc/                # 最小 libc（include/ に stdio.h など）
├── commands/  apps/hello/
├── rootfs/              # 初期 FS のもと
├── tools/               # TypeScript（Node 24 でそのまま動かす。AD-11）
├── tests/host/  tests/z80/
├── docs/
├── Makefile  VERSION  z80-lens.ref
├── package.json  tsconfig.json  vitest.config.ts
├── README.md  README.ja.md  CLAUDE.md  LICENSE
└── build/  obj/  external/   # 生成物と Z80-Lens への参照（git に入れない）
```

計画 18 章の配置との違い: `rootfs/`・`VERSION`・`z80-lens.ref`・テストの道具（`package.json` など）を足した。`build/` は生成物なので git に入れない。

## 2. メモリの配置

### 2.1 全体

（要件 MEM-01、D9）

| 番地 | 大きさ | 中身 | ABI v1 |
|---|---:|---|---|
| `0x0000`–`0x00FF` | 256 B | 0 ページ（入口の表。2.2） | 入口の番地を保証 |
| `0x0100`–`0x9FFF` | 39.75 KiB | アプリの領域（2.4） | 保証 |
| `0xA000`–`0xEFFF` | 20 KiB | OS のコードと定数 | 内部 |
| `0xF000`–`0xFBFF` | 3 KiB | OS の変数とバッファ | 内部 |
| `0xFC00`–`0xFFFF` | 1 KiB | OS のスタック | 内部 |

- **AD-02** OS の領域の中を、コードと定数・変数・スタックの 3 つに固定の境界で分ける。
  - 変数の番地は、コードの大きさが変わっても動かない。デバッグのときに番地を覚えやすく、記号の一覧と照らしやすい。
  - コードは 20 KiB、変数は 3 KiB まで伸ばせる。試作の実測（コードと定数 8,963 B、変数 488 B）に対して、十分な余裕がある。
- **AD-03** OS のスタックは 1 KiB とする（要件 MEM-03）。
  - 試作の実測の最大は 429 B だった（アプリの実行中のシステムコールを含む。付録 A.5）。
  - Z80 の実行テストで、RAM を `0xAA` で埋めてから動かし、使用量が 768 B（75%）を超えたら失敗にする。
  - テスト（`tests/z80/stack.test.ts`）は、場面ごとに、スタックの使っていない部分（SP より下）を埋め直してから動かし、場面ごとの深さを測る。結果を `build/stack.txt` に書く。各 Phase の値は、付録 C に記録する（要件 MSR-01）。

### 2.2 0 ページ

| 番地 | 中身 |
|---|---|
| `0x0000` | `jp boot`（起動。`reboot` と、`RST 00h` もここへ来る） |
| `0x0008` | `jp syscall_entry`（RST 08h。ABI v1 で保証。システムコールを実装する Phase 3 までは `jp unexpected_rst`） |
| `0x0010`–`0x0030` | 予約（`jp unexpected_rst`） |
| `0x0038` | `jp unexpected_rst`（`0xFF` を実行したときなど） |
| `0x0066` | `retn`（NMI。使わない） |
| その他 | 予約 |

- **AD-04** 予期しない RST（`0x10`〜`0x38`）は、`unexpected rst at <番地>` を表示して HALT する。割り込みが無効なので CPU は止まり、Reset で戻る（要件 BOOT-05）。壊れた状態で動き続けるより、止まった場所を観察できるほうを選ぶ。
  - 表示は、改行の後に `unexpected rst at 0x<16 進 4 桁>` と改行（例: `unexpected rst at 0x0100`）。行の途中でも、新しい行から出る。
  - 番地は、RST の命令そのものの番地（スタックの戻り先から 1 を引いた値）とする。`0xFF` を実行した場所が、そのまま読める。
  - 入口では、SP を OS のスタックの初めの値（`0x0000`）に置き直してから表示する（アプリや壊れた SP のままで C の関数を呼ばない）。
  - RST の番号（`0x10`〜`0x38` のどれか）は表示しない。番地のバイトを見れば分かる。
- 0 ページは OS のイメージ（Intel HEX）に含める。Reset ではイメージごと置き直すので、アプリが壊しても戻る。

### 2.3 OS の大きさの検査

（要件 MEM-02、BLD-05）

`tools/check-size.ts` が、リンカーのマップ（`.map`）から各領域の始まり・大きさ・終わりを読み、OS のイメージ（Intel HEX）の記録の番地と合わせて、次を検査する。終わりは「最後のバイトの次の番地」（排他的な上端）で扱う。

| 検査 | 失敗の条件 | 警告の条件 |
|---|---|---|
| コードと定数（`_CODE`・`_HOME`・`_INITIALIZER`・`_GSINIT`・`_GSFINAL`） | `0xA000` 以上 `0xF000` 未満の区間に収まらない | — |
| 変数（`_DATA`・`_INITIALIZED`・`_BSEG`・`_BSS`・`_HEAP`） | `0xF000` 以上 `0xFC00` 未満の区間に収まらない | — |
| 領域の重なり | 2 つの領域が重なる | — |
| 予期しない領域 | 上に無い名前の領域（0 ページの `_HEADER*` を除く）があり、大きさが 0 でない | — |
| イメージの記録 | Intel HEX の記録が `0x0000`〜`0x00FF`（0 ページ）と `0xA000`〜`0xEFFF`（コードと定数）の外にある | — |
| OS の大きさ（コード＋定数＋変数＋スタック 1 KiB。0 ページは除く） | 24 KiB を超える | 16 KiB を超える |

- 0 ページの `_HEADER0`〜（ABS の領域）は、マップでは番地が `0` と出て実際の置き場所が分からないので、イメージの記録の番地で確かめる（試作の `kproto.map` で確認）。
- 記号の一覧（`.noi`）は、マップの読み取りが正しいかを突き合わせるのに使う（両方にある領域の境界の記号が一致しなければ失敗）。
- 結果を `build/size.txt` に書き、CI の記録に残す（要件 MSR-01）。
- 読み取りの細部（Phase 1 の実装で決めた。実測は SDCC 4.6.0 のマップ）:
  - 領域の始まりと大きさは、マップの記号 `s_<領域>`・`l_<領域>`（`s__CODE`・`l__CODE` など）から読む。大きさが 0 の領域は、マップの領域の表に行が無く、記号だけがあるため。表の行がある領域は、行の値と記号の値が合うことも確かめる。
  - 区間に「収まる」は、始まりが区間の始まり以上で、終わりが区間の終わり以下であること。大きさが 0 の領域は、区間の終わりの番地にあってもよい。重なりの検査は、大きさが 0 の領域を除く。
  - Intel HEX は、道具が自分で読む（外部の部品を使わない。AD-11）。データの記録（種類 `00`）と終わりの記録（種類 `01`）だけを受け、チェックサムを確かめる。ほかの種類（64 KiB を超える番地のための記録）は失敗にする。
  - 24 KiB を超えるのは、3 つの区間のどれかに収まらないときだけである（20 KiB ＋ 3 KiB ＋ 1 KiB ＝ 24 KiB）。このときは、区間の誤りと、大きさの誤りの両方を出す。
  - 見つけた誤りは、最初の 1 つで止めずに、すべて報告する。
- 道具の終了コードは、合格（警告だけの場合を含む）が 0、検査の失敗が 1、使い方やファイルの誤りが 2。`make` は、`build/size.txt` を作るときにこの道具を動かすので、配置が決まりに外れたビルドは失敗する（このとき、`build/size.txt` は残らない。報告は画面に出る）。

### 2.4 アプリの領域

（要件 EXE-03、EXE-04。並びの細部は `executable-format.md`）

```text
0x0100  ┌─────────────────────────┐ ← 読み込む番地（LRX の load。ABI v1 で固定）
        │ イメージ（コード・定数・ │
        │ 変数の初期値）           │
        ├─────────────────────────┤ ← load + image_size
        │ BSS（OS が 0 で埋める）  │
        ├─────────────────────────┤
        │ （使わない）             │
        ├─────────────────────────┤ ← 0x9F00 − stack_size
        │ スタック（下へ伸びる）   │
0x9F00  ├─────────────────────────┤ ← 初めの SP
        │ 引数の領域（256 B）      │   argv[]（argc+1 個）と文字列
0x9FFF  └─────────────────────────┘
```

- 引数の領域は、`argv` の配列（最大 17 個 × 2 B）と文字列（最大 127 B と NUL）が入る 256 B とする（要件 MEM-05）。
- OS は、`load + image_size + bss_size + stack_size ≤ 0x9F00` を 32 ビットで計算して検査する（試作と同じ）。
- `stack_size` には下限（64 バイト。`executable-format.md` EF-06）を設け、OS のローダーと `lrx-builder.ts` の両方で検査する（下限より小さければ ENOEXEC）。下限が無いと、例えば `image_size=0x9E00`・`stack_size=0` の LRX が検査を通り、起動の時にイメージの最後を壊す。`lrx-builder.ts` の既定の値は 1,024 バイトとする。
- 初期値つきの変数は、初期値をイメージに持ち、アプリの crt0 が起動の時に BSS の中の置き場所へ写す（`executable-format.md` EF-05）。
- 動的なメモリ確保（`malloc`）は v1.0 では提供しない（要件 MEM-04）。

## 3. 動作の流れ

### 3.1 起動

```text
Z80-Lens: OS のイメージ（0 ページ＋0xA000〜）を RAM に置き、PC=0x0000 で動かす
0x0000  jp boot
boot:   DI → SP=0x0000（最初の push は 0xFFFE）→ 変数の領域を 0 で埋める → 初期値を写す → call kmain
kmain:  bios_init（UART の Break を消す）
        → bios_fs_connect（RESET で全ハンドルを閉じ、GET_VERSION で HostFS と版を確かめる。bios.md 6.2）
        → tty・FD の初期化（FD 0〜2 = /dev/tty）、カレントディレクトリ = /
        → 起動の表示（3.7）→ shell_run（戻らない）
```

- 起動のたびに HostFS へ RESET を送る。Z80-Lens の Reset（ハンドルを消す）でも `reboot`（Z80-Lens はハンドルを持ったまま）でも、ゲストとホストのハンドルがそろう。（要件 BOOT-04、BOOT-05）
- HostFS が無いときは、ポートの読み出しが `0xFF` になる（Z80-Lens の PortIOBus の決まり）。プロトコルは STATUS に `0xFF` を使わないことにし、これで「HostFS が無い」と分かるようにする（`hostfs-protocol.md` で決める）。このときもシェルを起動し、ファイルの操作は EIO を返す。（要件 BOOT-02、AD-05）
- `reboot` は `0x0000` へ飛ぶ。変数を 0 で埋め直すので、FD の表・カレントディレクトリ・tty の状態はすべて初期化される。コードは置き直さない（RAM のコードが壊れていたら、Z80-Lens の Reset で戻す）。

### 3.2 シェルの 1 行

```text
shell_run:
  プロンプト → tty_read_line（行の入力。Ctrl-C なら捨ててやり直し。Ctrl-D は無視。syscall.md SC-22）
  → parse_line（引数・引用符・リダイレクト。誤りなら表示して次の行へ）
  → redirect_apply（FD 0・1 を控えてから、開いたファイルに差し替える）
  → 組み込みコマンド / program_run（外部コマンド）   ※ redirect_apply が失敗したら実行しない
  → command_cleanup（3.5）                          ※ 成功・失敗によらず必ず通る
```

- `redirect_apply` が途中で失敗したとき（例: `cat < /home/readme.txt > /missing/out` で、入力は開けたが出力を開けない）は、エラーを表示し、コマンドを実行せずに `command_cleanup` へ進む。差し替えた FD 0 は、ここで閉じて控えに戻る。FD を控えた後のすべての道は `command_cleanup` を通る。（要件 SH-03、EXE-06）

- `redirect_apply` は、入力（`<`）を先に、出力（`>`・`>>`）を後に開く（行の中で書いた順によらない）。両方が誤りのときは、入力のエラーを出す（要件 ERR-05）。`cat < a > a` と `cat < a >> a` は、入力で `a` を開いた後なので、出力を書くために開くところで EBUSY になり、実行されない（開いているファイルは、書くためには開けない。`syscall.md` 3.2）。
- コマンドの探し方は要件 SH-04 のとおり。外部コマンドのパスは `fs/path.c` で正規化してから `program_run` に渡す。

#### 行の解析

（要件 SH-02、SH-03、MEM-05。`shell/parse.c`）

- **AD-18** 行は、その場で区切る（別のバッファを持たない）。結果は、引数の配列（行の中を指す。最大 16 個と、終わりの NULL）、入力の名前、出力の名前、足す（`>>`）かどうか。
  - 語は、空白と TAB で区切る。引用符（`"…"`・`'…'`）は、語の一部を囲める（`a"b c"d` は `ab cd` の 1 語）。引用符そのものは取り除く。`""` は、空の引数になる。
  - 引用符の中では、空白・TAB・`<`・`>`・もう一方の引用符は、ただの文字である。
  - リダイレクトの記号（`<`・`>`・`>>`）は、引用符の外なら、どこでも語を切る（`echo a>b` は `echo a > b`）。記号の後の 1 語が名前で、引数には数えない。行のどこに書いてもよい（`> f echo a` も同じ）。
  - `2>f` は、引数 `2` と `> f` になる（標準エラー出力のリダイレクトは無い。要件 SH-03）。
  - 空の行と、空白だけの行は、何もしない（誤りではない）。
- 行の誤りは、左から読んで最初に確かになったものを 1 つだけ出し、コマンドを実行しない（要件 ERR-05）。文は `lrex: <文>` の形で出す（コマンド名がまだ決まらないので、シェルの名前を使う）。

| 誤り | 確かになる位置 | 文 |
|---|---|---|
| 引数が 16 個を超える | 17 個目の引数の始め | `too many arguments` |
| 同じ向きのリダイレクトが 2 つある | 2 つ目の記号 | `too many redirections` |
| リダイレクトの名前が無い | 記号の後の、行の終わりか、次の記号 | `missing file name` |
| 引用符が閉じていない | 行の終わり | `unterminated quote` |
| コマンドが無い（リダイレクトだけの行） | 行の終わり（ほかの誤りが無いとき） | `missing command` |

  - 例: `cat < a < "b` は、2 つ目の `<` で `too many redirections`（引用符は、まだ読んでいない）。`echo "a > b` は `unterminated quote`（`>` は引用符の中）。`cat <<x` と `cat >>> x` は `missing file name`。`> f` は `missing command`（ファイルを作らない）。
  - これらはエラー番号ではない。エラー番号の文（`syscall.md` 5 章）とは別に、`shell/parse.c` が持つ。
  - 名前が空（`> ""`）は、行の誤りにしない。開くときに ENOENT になる（空のパス。`syscall.md` 1.5）。

#### コマンドの実行（Phase 1）

- エラーは、`<コマンド名>: <エラーの文>` と改行で出す（要件 SH-05）。コマンド名は、打たれたままの最初の引数。リダイレクトのファイルを開けないときも、この形で出す。
- Phase 1 には、FD とファイルがまだ無い。次の 2 つは、後の Phase までの仮の動きとする。
  - リダイレクトのある行は、`<コマンド名>: Function not implemented`（ENOSYS）を出して、実行しない（組み込みコマンドでも、無いコマンドでも同じ。リダイレクトを開くのは、コマンドを探すより先のため）。Phase 2 で FD の表を、Phase 4 でリダイレクトを足す。
  - 組み込みコマンドに無い名前は、HostFS に接続できていなければ `<名前>: I/O error`（EIO。最終の形と同じ。3.1）、接続できていれば `<名前>: Function not implemented`（ENOSYS。外部プログラムの実行は Phase 3）。
- 組み込みコマンドの出力は、Phase 1 では tty に直接書く（Phase 2 から、FD 1・FD 2 を通す）。
- **AD-19** `help` は、その版で使えるものだけを載せる（使えないコマンドを見せない）。形は次のとおりとし、Phase が進むたびに行を足す。Phase 1 は、`Built-in commands:` の行と、`help`・`echo`・`reboot` の 3 行だけを出す。

```text
Built-in commands:
  help            show this help
  cd [dir]        change the current directory
  pwd             print the current directory
  echo [arg...]   print the arguments
  reboot          restart the OS
External commands (in /bin):
  ls [path]   cat [file...]   cp src dst   rm file...
  mkdir dir...   uname   hello [arg...]
Redirection:
  command < file   command > file   command >> file
```

- `echo` にオプションは無い（`echo -n` は `-n` を出す）。引数が無ければ、改行だけを出す。
- **AD-20** `reboot` は、受信してまだ読んでいない文字を捨ててから（`bios_console_cancel`）、起動し直す。
  - 理由: Enter が CR LF のとき、`reboot` の行は CR で決まり、LF が受信に残る。起動は CR の印を消すので（`syscall.md` SC-18）、残った LF が空の行になり、プロンプトが 2 つ出る。
  - `reboot` の後ろに続けて打ってあった文字も捨てる（起動し直す前の入力を、新しい起動に持ち込まない）。LF が `reboot` より後に届いた場合は、空の行が 1 つ増える（防がない）。
  - Z80-Lens の Reset と電源投入の起動は、受信を捨てない（`bios.md` の `bios_init`）。

### 3.3 外部プログラムの実行

```text
program_run(path, argc, argv):
  k_stat → 通常のファイルか（ディレクトリとデバイスは開かない）
  k_open（FD を 1 つ一時的に使う）→ k_stat（開いた後の大きさ。executable-format.md EF-11）
  → ヘッダ 32 B を読む → 検査（要件 EXE-03）
  → イメージを 0x0100 へ直接読む（転送は 256 B ずつ。k_read は 32,767 B ずつ）→ 足りなければ ENOEXEC
  → k_close → BSS を 0 で埋める → 引数を 0x9F00〜へ置く
  → program_start(info)       ……アプリが動く……
  ← 0〜255 の終了コード（exit・main の戻り）か、負のエラー番号（実行できない・Ctrl-C。syscall.md SC-05）
```

- `program_start`（`arch/z80/syscall.s`）は、IX を積んでから、その時の SP を `kernel_sp` に覚え、SP をアプリの初めの SP にして、戻り先に `main_returned` を積んで、HL=`argc`・DE=`argv` で入口へ飛ぶ。`main_returned` は、DE の下位 8 ビットを終了コードにして、`program_exit` と同じ道へ進む（`exit` のシステムコールは通らない。Break も確かめない。`abi-z80.md` 6 章）。
- シェルとカーネルの呼び出しの積み重ねは、アプリの実行中も OS のスタックに残る。システムコールは、その上（`kernel_sp` から下）を使う。（付録 A.5）
- 検査や読み込みに失敗したときは、アプリの領域が途中まで書き換わっていることがあるが、実行はしない。

### 3.4 システムコール

（要件 SYS-01〜SYS-04。レジスタの約束は `abi-z80.md`）

```text
アプリ: 引数のブロック {番号, a0, a1, a2} を作り、HL=ブロックで _lrx_syscall を call
_lrx_syscall:  rst 0x08 / ret
syscall_entry: アプリの SP を user_sp に覚える → SP=kernel_sp
               → call syscall_dispatch（HL=ブロック。C）→ SP=user_sp → ret（DE=戻り値）
syscall_dispatch:
  1. Break が来ていれば → Ctrl-C の後始末（3.6）→ program_exit(-EINTR)
  2. 引数のブロック全体がアプリの領域にあるか（無ければ EFAULT。番号はまだ読まない）
  3. 番号を読んで振り分け（定義の無い番号は ENOSYS）
  4. 番地の引数の検査（範囲は EFAULT。パスの文字列は ENAMETOOLONG も。syscall.md 1.4）
  5. k_* を呼ぶ（残りの引数の検査は k_* が行う。順は syscall.md 3 章の各表）→ 戻り値（負はエラー）
```

- アプリのスタックの消費は、`call` と `rst` の戻り先の 4 B だけ。
- 番号を読む前にブロックを検査するので、不正な HL では番号によらず EFAULT になる（要件 SYS-03、ERR-05。試作の `program.c` と同じ順）。
- アプリが動いていないとき（`kernel_sp` が 0）の RST 08h は、何もせずに ENOSYS を返す。

### 3.5 プログラムの終わりと後始末

- `program_exit(status)` は、SP を `kernel_sp` に戻し、IX を戻し、`kernel_sp` を 0 にして（アプリが動いていない印。3.4）、`program_start` から `status` を返す。`status` は、0〜255 の終了コード（`exit` の引数と `main` の戻り値の下位 8 ビット）か、負のエラー番号（Ctrl-C は `-EINTR`）である（`syscall.md` SC-05）。`exit`・`main` の戻り・Ctrl-C のどの道も、この 1 つの手順を通る（試作の `kproto_head.s` と同じ）。アプリの領域の中身はそのまま残る（観察できる）。
- **AD-06** 後始末は、組み込みコマンドの後にも外部コマンドの後にも、同じ `command_cleanup` で行う。（要件 EXE-06、SH-03）
  1. FD 3〜7 で開いているものを、すべて閉じる（HostFS のハンドルも閉じる）。閉じるときのエラーは表示しない。エラーでも、FD は必ず空く（`syscall.md` SC-17）。HostFS のハンドルが必ず閉じるのは、HostFS が正常に答える場合である。CLOSE か CLOSEDIR が起きないはずの誤り（EIO）で失敗したときは、HostFS の側に、ファイルかディレクトリのハンドルが残ることがあり、`reboot` か Reset で回復する（要件 EXE-06 の例外）。
  2. FD 0〜2 は、コマンドの前に控えた中身（ふつうは `/dev/tty`）と違えば、今の中身を閉じてから控えを戻す。

  これで、リダイレクトのファイル、アプリが開いたまま終わったファイル、アプリが閉じて開き直した FD 0〜2 を、どれも漏らさずに閉じられる。
- `/dev/led` の書きかけの数字は、FD を閉じるときに確定させる（要件 DEV-02）。

### 3.6 Ctrl-C

（要件 CON-05）

| 場面 | 動き |
|---|---|
| シェルの行の入力中 | 行を捨て、`^C` と改行を出して、新しいプロンプトへ |
| アプリが tty を読んでいる最中 | `tty_read_line` が EINTR を返し、`syscall_dispatch` が `program_exit(-EINTR)` で終える |
| アプリがシステムコールを呼んだとき | 入口で Break のフラグを見て、同じく終える |
| アプリがシステムコールを呼ばずに回り続ける | 止まらない。Z80-Lens の Reset で戻る（制約として文書に書く） |

- Break のフラグは UART の状態のビットで見る（`bios_console_break`）。
- アプリを終えるときも、シェルの行の入力と同じく、コンソールに `^C` と改行を出す（標準出力がファイルに向いていても、コンソールに出す。`syscall.md` SC-16）。
- Ctrl-C を扱うときは、UART の制御に `0x03`（受信 FIFO を空にする `0x01` と Break を消す `0x02`）を 1 回書く（`bios_console_cancel`）。受信してまだ読んでいない文字は、先に打ったものも含めてすべて捨てる（要件 CON-05）。
  - 理由: Z80-Lens の `sendBreak` は FIFO の最後に `0x03` を足すので、先頭が `0x03` とは限らない。FIFO が満杯なら `0x03` は入らず、フラグだけが立つ。1 文字だけ読み捨てる方式では、ほかの入力を失うか、来ない `0x03` を待って止まる。
  - テスト: 先に打った文字がある、Ctrl-C の後に打つ、FIFO が満杯、Ctrl-C を続けて 2 回、の 4 つ。

### 3.7 起動の表示

（要件 BOOT-01。計画 24 の完成イメージに合わせた）

```text
LrexOS v1.0.0
Copyright (c) 2026 rex0220
Licensed under the MIT License.

Platform : Z80-Lens
CPU      : Z80
Memory   : 64 KiB
Storage  : HostFS (protocol 1)

lrex:/$ 
```

- HostFS が無いときは `Storage  : none (HostFS not found)`、版が合わないときは `Storage  : none (HostFS protocol <n> not supported)` とする。
- 版の文字列は `VERSION` ファイルから Makefile が作る（`include/lrexos/version.h`。git に入れない）。`uname` も同じ文字列を使う（`LrexOS 1.0.0 z80`）。
- **AD-16** `VERSION` は、開発中の Phase が出す版にする（Phase 1 の間は `0.1.0`。要件 20 章の表）。Phase を始めるときに上げる。開発中であることを示す印（`-dev` など）は付けない（起動の表示と `uname` の形を、版によって変えない）。
- 名前（`Z80-Lens`・`Z80`・`64 KiB`）はボードと CPU の部分が持ち、共通の部分には書かない。
- 計画 24 の「Booting kernel... OK」などの行は、実際の段階と結び付かないので出さない（AD-07）。

## 4. FD・HostFS のハンドル・エラー

### 4.1 FD の表

（要件 SYS-05。計画 27 の 6）

| 項目 | 中身 |
|---|---|
| 種類 | 空き・tty・デバイス・ファイル・ディレクトリ（HostFS）・`/dev` の一覧 |
| 向き | 読む・書く（open のモードから） |
| HostFS のハンドル | ファイル・ディレクトリ（HostFS）のとき、HostFS が返したハンドル（0〜15） |
| 一覧の位置 | `/dev` の一覧のとき、次に返すデバイスの番号（0〜4。4 は終わり） |
| デバイス | デバイス表の番号 |
| デバイスの状態 | `/dev/led` の書きかけの数字、`/dev/dip` の読み終わり など |

- FD は 8 個（0〜7）。新しい FD には、空いている最小の番号を使う。
- FD と HostFS のハンドルは 1 対 1 とし、共有しない（`dup` は無い）。ゲストが同時に使う HostFS のハンドルは最大 8 個で、HostFS の上限 16 個に届かない（HostFS が正常に答える場合。`syscall.md` SC-17 の例外でハンドルが残ったときは、この限りでない）。
- `/dev` のデバイス・tty・`/dev` の一覧は、HostFS のハンドルを使わない。`/dev` の一覧の FD は、`readdir`・`closedir` ではディレクトリの FD として扱い、位置を FD ごとに持つ。閉じるときと後始末では、HostFS に何も送らない。
- 読み書きの位置は HostFS のハンドルが持ち、ゲストは持たない（`lseek` が無いため）。

### 4.2 ファイルの API の振り分け

```text
k_open(path) → path_resolve（カレントディレクトリから正規化）
             → /dev と /dev/<名前> はデバイス表（HostFS に渡さない。要件 DEV-01）
             → それ以外は bios_fs_open（HostFS）
```

- `/dev` と、その中のパスは、`open`・`stat`・`unlink`・`mkdir`・`opendir` のどれも、カーネルがデバイス表で答え、HostFS に渡さない（操作ごとの結果は `syscall.md` 4.1 の表）。HostFS の中身にも、接続しているかどうかにも依存しない。
- `/dev` の `opendir` は、デバイス表から一覧を作る（HostFS のハンドルを使わない）。HostFS の `/dev` は空のディレクトリで、`ls /` に `dev` が出るように初期 FS に置く。
- `/dev` の中に作る操作と、デバイスを消す操作は、EINVAL で拒否する。
- ルート `/` の `stat` も、カーネルが答える（HostFS が無いときも `cd /` が動く。`syscall.md` SC-06）。

### 4.3 エラーの流れ

```text
HostFS（ERROR のポートにコード）→ bios_fs_*（負のエラー番号に変える）→ k_*
  → シェル: error.c の文で「<名前>: <文>」を出す
  → アプリ: システムコールの戻り値（DE）→ libc はそのまま返す → コマンドは libc の文で表示
```

- **AD-08** エラーの英語の文は `include/lrexos/errtext.h` の 1 か所に書き、カーネル（`error.c`）と libc の両方が使う。テストで、すべての番号に文があることを確かめる。libc の文の表は外部コマンドごとに入る（1 本あたり数百 B）が、アプリの領域に対して小さい。
- **AD-09** HostFS のエラーのコードは、LrexOS のエラー番号と同じ値にすることを `hostfs-protocol.md` に推奨する（BIOS の変換が「符号を変えるだけ」になり、観察もしやすい）。値の表は `syscall.md` が持つ。

## 5. ビルド

### 5.1 Makefile

| 目標 | 作るもの |
|---|---|
| `make`（`all`） | 下のすべて |
| `make kernel` | `build/lrexos.ihx`・`.noi`・`.map`、`build/size.txt` |
| `make apps` | `build/bin/*.lrx`（外部コマンド 7 本。`hello` を含む） |
| `make rootfs` | `build/rootfs.json`（初期 FS。`rootfs/` ＋ `build/bin/`） |
| `make dist` | `build/dist/`（OS のイメージ・記号の一覧・初期 FS・マニフェスト） |
| `make test-host` | `tests/host/` をホストの C コンパイラで組み立てて実行 |
| `make check` | 大きさの検査（`check-size`。2.3）、共通の部分の検査（`check-common`。AD-01）、警告の設定の検査（`check-warnings`。`abi-z80.md` 8.2）。3 つは、別々にも動かせる |
| `make link` | `external/z80-lens`（Z80-Lens の作業コピーへのリンク。AD-17） |
| `make clean` | `obj/`・`build/` と、作ったヘッダ（`include/lrexos/version.h`）を消す |

- SDCC: OS は `-mz80 --opt-code-size --Werror --nostdlib --no-std-crt0 --code-loc 0xA000 --data-loc 0xF000`、アプリは `--code-loc 0x0100 --data-loc 0`（変数の領域をコードのすぐ後ろに続けて置く。`executable-format.md` EF-07。設定の全体は `abi-z80.md` 8.1）。
- libc は、1 つの関数を 1 つのオブジェクトにして `sdar` でライブラリ（`build/libc/lrexos.lib`）にまとめ、アプリは使う関数だけをリンクする（`abi-z80.md` AB-08）。
- リンクの失敗で、途中の成果物を残さない（要件 BLD-03）。SDCC は、リンクが未定義の記号で失敗しても、`.ihx`・`.noi`・`.map`・`.lk` を残す（実測。付録 A.2）。
  - リンクの規則は、失敗したら、自分が作るこの 4 つをすべて消してから、失敗で終わる（`.DELETE_ON_ERROR:` が消すのは規則の目標の 1 つだけなので、それだけには頼らない）。
  - アプリのリンクが失敗したときは、前に成功したビルドの `build/bin/<名前>.lrx` も消す（古い LRX が、初期 FS や配布物に入らないようにする）。
  - `lrx-builder` が検査で失敗したときも、同じく、前のビルドの `.lrx` を消す（`executable-format.md` 6.3）。
  - `.DELETE_ON_ERROR:` も置く（`lrx-builder` など、ほかの規則の作りかけを消す。変わっていない前のファイルは消さないので、上の 2 つは、規則が自分で消す）。
- SDCC の版を `sdcc --version` で確かめ、4.6.0 でなければ止める（要件 BLD-01）。SDCC を使わない目標（`test-host`・`link`・`clean`）では確かめない。
- 途中の成果物（`.rel`・`.lst`・`.sym`・`.asm` と、リンカーの出力）は `obj/` に、使う成果物は `build/` に置く。2 つの置き場所は、`make OBJ=… BUILD=…` で変えられる（ビルドのテストが、本物の成果物を壊さずに、失敗するビルドを起こすのに使う）。
- 各 Phase の Makefile は、その Phase までに実装した目標だけを持つ（Phase 1: `all`・`kernel`・`test-host`・`check`・`link`・`clean`）。
- 警告は `--Werror` で誤りにする。認める警告は、`abi-z80.md` 8.2 の表のものだけとする（`main(int argc, char **argv)` の warning 323 を、アプリのコンパイルにだけ。計画 16.3 の例の warning 85 を、そのテスト用のファイルにだけ。要件 BLD-04、AB-07）。

### 5.2 道具

- **AD-11** `tools/` は TypeScript で書き、Node 24 の型の取り除き（`node tools/x.ts`）でそのまま動かす。外部の npm の部品は使わない。
  - 理由: JSON と base64 を扱う FS イメージは、C より短く正確に書ける。Node はテスト（Vitest）のためにすでに必要。
  - 制約: Node がそのまま動かせる書き方（`enum`・`namespace` などを使わない）に限る。
- **AD-21** 道具が画面とファイル（`build/size.txt` など）に出す文は、英語（ASCII）とする。
  - 理由: CI の記録や、ほかの道具から読むときに、文字コードの違いで崩れない。OS の表示（要件 ERR-04）と同じ扱いにする。
  - Makefile が自分で出す誤りの文（SDCC の版、`make check` の検査）は、開発者に向けた日本語のままとする。

| 道具 | 入力 → 出力 |
|---|---|
| `lrx-builder.ts` | SDCC の `.ihx`・`.noi` → `.lrx`（イメージの連続・領域の重なり・範囲・入口とその位置・スタックの下限を検査） |
| `fs-image.ts` | `rootfs/` と `build/bin/` → `rootfs.json`（パスの順・base64・要件 FS-02 と FS-05 の検査） |
| `check-size.ts` | `.map`（と突き合わせの `.noi`）→ 配置と大きさの検査（2.3） |
| `manifest.ts` | `build/dist/` → `manifest.json`（版・コミットの SHA・各ファイルの SHA-256・SDCC の版） |

- FS イメージの検査の規則は、Z80-Lens の Import の検査（`src/hostfs/image.ts`）と同じでなければならない。Phase 5a で、両方に同じ正しい例と誤りの例を通すテストを置く。

## 6. テスト

### 6.1 lrexos のテスト

| 種類 | 場所 | 中身 |
|---|---|---|
| ホストの C | `tests/host/` | パスの正規化・行の解析・FD の表・デバイスの値の解釈・LRX の検査・エラーの文。BIOS はテスト用の実装（文字列のコンソール、メモリ上の小さな FS）に差し替える |
| Z80 の実行 | `tests/z80/` | Z80-Lens の core で OS を起動し、UART で打って出力を確かめる。ABI・システムコール・コマンド・リダイレクト・資源の解放・スタックの使用量 |
| 道具 | `tests/tools/` | LRX と FS イメージの生成、大きさの検査。Makefile の決まり（失敗したリンクが成果物を残さない、`make check` の 3 つの検査が違反を見つける、警告の出るソースでビルドが失敗する） |

- Z80 の実行テストの土台は、試作の `Machine`（付録 A.5）を発展させた `LrexMachine` とする。
  - 入力待ちは、入力を読む BIOS の関数（`bios_console_rx_ready`。番地は `.noi` から取る）の入口にブレークポイントを置き、受信 FIFO が空で、Break も立っていなければ「待っている」と判断する（1 区切りの単位ではなく、命令の単位で止まる）。
  - HostFS の「ある」と「版が合わない」の起動の表示は、Phase 1 では、RESET と GET_VERSION だけに答える試験用のデバイスを `0x40`〜`0x4F` に取り付けて確かめる（付録 A.1 と同じ形）。
  - Phase 1 は Z80-Lens の `cpm` モードのボードを使う。Phase 2 からは `lrexos` モードのボードを使い、HostFS は Z80-Lens の本物（core のデバイスと `src/hostfs/`）を使う。
- lrexos のテストは、Z80-Lens の `src/core`・`src/loader`・`src/hostfs` を `@z80-lens/*` で import する（要件 REL-03。試作の `vitest.config.ts` と `tsconfig.json` の形）。
- **AD-17** `@z80-lens/*` は `external/z80-lens/src/*` を指す。`external/z80-lens` は、手元では `make link` が作るリンク（既定は隣の `../z80-lens`。`Z80_LENS_DIR` で変えられる）、CI では `z80-lens.ref` の SHA を取り出したものとする。
  - `make link` は、テストが使う層（Phase 1 は `src/core`・`src/loader`）が `z80-lens.ref` のコミットと違うときに、警告を出す（止めない）。Z80-Lens の作業コピーが先へ進んでいても、使う層が同じなら警告は出ない。
  - 理由: Phase 2 からは 2 つのリポジトリを同時に直すので、手元では作業コピーをそのまま使えるほうがよい。固定した版での合格は、CI が確かめる。
  - `npm test` は、先に `make all link` を行う（`package.json` の `pretest`）。古いイメージでテストが通ることを防ぐ。

### 6.2 CI

- **lrexos**（GitHub Actions）
  1. SDCC 4.6.0 を公式の Linux 版の配布物から入れる。SHA-256 を `tools/sdcc.sha256` で確かめ、キャッシュする。
  2. `make`、`make check`、`make test-host`
  3. `z80-lens.ref` の SHA で Z80-Lens を取り出し、`npm ci`、型検査、Vitest
- **Z80-Lens**: 取り込んだ `os/lrexos/` の成果物で、起動と基本の操作の結合テストを行う。SDCC は使わない（要件 TST-03）。

## 7. Z80-Lens との統合

### 7.1 履歴の分岐の禁止（方式 B）

（要件 HIS-02、HIS-03。付録 A.4 の比較で採用。差分は Phase 1 で試作とともに消えるため、要点をここに残す。付録 B の 3 回のレビューで、試作の差分に無かった入口を足した）

**門（`BoardGate`）の状態**（**AD-14**）

`'forbid'` のボードは、新しい実行と状態の変更を通すかどうかを 1 つの門で決める。`'truncate'` のボードでは門は常に「開」で、今の動きを変えない（要件 HIS-03）。

| 操作 | 開（最新位置） | 過去位置 | Reset が要る（再生の失敗の後） |
|---|---|---|---|
| 記録の再生（過去位置の Step / Run・位置の移動） | — | 許可（内部の道） | —（履歴は空） |
| 新しい実行（`advance`・`step`・`runBatch`）・外からの入力・部品の直接の変更 | 許可 | 拒否 | 拒否 |
| 公開の履歴の消去（`History.clear`・`reset`）・記録の切り替え（`setRecording`） | 許可 | 拒否 | 拒否 |
| ホスト側の変更（アップロード・Import・初期化） | AD-10 の条件で許可 | 拒否 | 拒否 |
| Board の Reset・プログラムの読み込み | 許可 | 拒否（UI は先に最新位置へ戻す） | **許可**（立て直しの道） |
| 状態を変えない読み出し・UART の `takeOutput` | 許可 | 許可 | 許可 |

- 拒否は、どれも状態を変える前に行う。
- 立て直しの道: 「Reset が要る」での Board の Reset は、内部の道ですべての初期化（lrexos モードでは OS の置き直しと HostFS の初期化を含む）を終えてから門を「開」にする。途中で失敗したら「Reset が要る」のまま。
- 「Reset が要る」での `runBatch` は、HALT とブレークポイントの判定より先に拒否する（止まった理由を普通に返さない）。過去位置での `runBatch` は、記録の再生として今のとおりに動く。
- 「過去位置」から「開」に戻すのは、History が最後の記録を当て終え、CPU の状態を入れ終えた後とする（`cursor === count` を見ただけで早く開けない）。
- 状態を変えない読み出し（`cpu.getState`・`cpu.savePackedState`・`memory.peek`・各デバイスの `getState`・UART の STATUS の読み出し・HostFS の STATUS などの読み出し）は、どの状態でも許す。

**変更点**

| 部分 | 変更 |
|---|---|
| `History` | `branchPolicy: 'truncate' \| 'forbid'`（既定は `'truncate'`）。検査を用途で 2 つに分ける（取り違えないように）。普通の変更の検査は、門が「開」でなければ投げる（過去位置は `PastPositionError`）。立て直しの始めの検査（Board の Reset・プログラムの読み込みだけが使う）は、過去位置のときだけ投げ、「Reset が要る」では通す。試作の `assertMayChangeBoard` は 1 つだったので、Phase 2 で分ける |
| 門 | Board が作り、各部品（`Z80Cpu`・`MappedMemory`・`PortIOBus`・各デバイス・HostFS）を作るときに渡す。部品は非公開の読み出し専用のフィールドに持ち、外から外したり差し替えたりできない。門の状態を変えられるのは History と Board だけ（作るときに渡す非公開の操作）。確かめるのは真偽値を 1 つ見るだけにし、最新位置の連続実行の性能への影響は、Z-09 の性能の確認（要件 HFS-08・MSR-02 の 3）で確かめる |
| 外からの入力 | `Uart.receive`・`Uart.sendBreak`・`DipSwitch.setValue`・`DipSwitch.toggle`・`KeyInput.setValue`・`KeyInput.setKey`・`DiskController.setMedium` は、状態を変える前に門を確かめる。試作は、公開の書き換えられるプロパティ `hostInputGuard` に History が検査の関数を入れたが、外から外せるので、本番は門にする |
| 部品の直接の変更 | 状態を変える公開の入口は、状態を変える前に門を確かめる。CPU: `advance`・`step`・`setState`・`reset`・`requestNmi`・`loadPackedState`。メモリ: `write`・`load`・`clear`。`PortIOBus`: `read`・`write`・`attach`。各デバイス: `read`・`write`（状態を変えるもの。UART の DATA の読み出し、UART の DATA と制御・LED・7 セグメントへの書き込みなど）・`reset`。HostFS: 状態を変えるポートの操作と `reset`（AD-10）。`board.cpu` などは公開のまま残す（Z80-Lens のテストが 150 か所ほどで直接使うため、型を絞らない） |
| 内部の道 | History が記録を当てる道（CPU の状態の入れ直し、メモリへの書き戻し、デバイスの `undo` / `redo`）と、Board の Reset・プログラムの読み込みが部品を初期化する道は、門を見ない内部の道とする。Board を作るときに Board と History にだけ渡し、外からは呼べない（今は History も公開の `memory.write`・`cpu.loadPackedState` を使っているので、分ける） |
| ホストへの出力 | `Uart.takeOutput`（ターミナルが送られた文字を引き取る）は、どの状態でも許す。送信バッファはゲストから見えず（送信の準備のビットは常に 1。`uart.ts` の `status()`）、履歴の対象でもないので、分岐にならない |
| 変化の知らせ | `'forbid'` のボードのデバイスの `changeListener` を変えられるのは、そのボードを作るときに結び付けた History だけとする（登録と解除の非公開の操作を、Board を作るときにその History へ渡す）。外からの代入も、公開の `History` を別に作ってそのデバイスを渡すことも、知らせ先を変えない（拒否する）。知らせ先を奪われると、最新位置の変化が記録されず、最後の守りも効かなくなるため |
| 最後の守り | `handleDeviceChange` で、`'forbid'` の過去位置に変化が届いたら、変化を `undo()` して内部の誤りとして投げる（門を確かめ忘れたデバイスを見つけるため） |
| Board | `reset`・`loadProgram` は、先に立て直しの始めの検査を呼ぶ。`History.setRecording` は、普通の変更の検査を呼ぶ。`'lrexos'` モードでは、Board を作り終えたら `PortIOBus` の割り当てを固定する（後の `attach` は拒否）。部品を作る順は、モードの確定 → 門 → メモリ・バス・デバイス・CPU（門を渡す）→ ポートの割り当て → History（内部の道と門の操作を渡す）→ ポートの固定とする（今はフィールドの初期化で作っている部品を、コンストラクターの中へ移す） |
| 履歴の消去 | 公開の `History.clear()`・`History.reset()` も、先に普通の変更の検査を呼ぶ（過去位置で履歴を消すと、そこから記録の無い新しい実行ができ、HostFS と食い違うため）。内部の例外の処理で履歴を捨てる道は、公開しない別のメソッドに分ける |
| 再生の失敗 | `'forbid'` で記録を当てるのに失敗したら（内部の誤り。`advance`・`seek`・`stepBack` のどれでも）、履歴を捨て、門を「Reset が要る」にする（要件 HIS-02）。`'truncate'` は今のまま（今の位置が新しい出発点になる） |
| 検査の時点 | 門は、**最初に状態を変える直前** に確かめる。引数の取り出しと検証（呼び出し元のオブジェクトを読むので、getter などの外のコードが動き、その中で履歴の位置を動かせる）を先に終え、検査の後は、検証を済ませた写しだけを使う。状態を変えている途中で外のコードを呼ぶ必要があるときは、履歴の移動などの再入を拒否する。入口での早い拒否は残してよい（大きな入力を読む前に断れる）。`MappedMemory.load`・`Board.loadProgram` が当たる |
| 方針の決め方 | 試作は `BoardOptions.historyBranchPolicy` で渡したが、本番は **モードから決める**（`'lrexos'` なら `'forbid'`、ほかは `'truncate'`）。外から変えられないようにする |

- 試作の結果: Z80-Lens の全テスト 9,702 件が通り、型検査と lint も通った。変更は `src` の 10 ファイル・約 81 行。上の表のうち、門・部品の直接の変更・内部の道・変化の知らせ・ポートの固定・履歴の消去・再生の失敗・検査の時点は試作に無く、Phase 2 で足す。
- 試作の R6（CP/M のディスクの交換を `'forbid'` で拒否する）は、本番のモードの組み合わせでは作れない（CP/M は常に `'truncate'`、lrexos モードにはディスクが無い）。本番では、`'forbid'` の門と `DiskController` を組み合わせた部品の単体のテストにする。CP/M の動きは変えない（要件 HIS-03）。履歴に残らない変更を拒否するという R6 の目的は、HostFS のテストでも確かめる。
- 守る範囲: `'forbid'` のボードで、ボードの状態（CPU・メモリ・デバイス・HostFS・履歴）を変えられる **公開の入口のすべて**（メソッドと、書き換えられる公開のプロパティ）を、門の状態に従わせる。Phase 2 の着手時に、Z80-Lens の公開の入口（`Board`・`History`・各デバイス・`Z80Cpu`・`MappedMemory`・`PortIOBus`・HostFS）を棚卸しして表にし、各入口に検査とテストを置く（Z-09）。上の表と AD-10 は、Phase 0 で見つけた入口である。
- **AD-10** HostFS は History の対象のデバイスに **入れない**（要件 HFS-06）。試作の R7 は、検査の働きを見るため HostFS の形のものを History に渡したが、本番では次の 2 つの入口を守る。
  - **ホスト側の変更**（アップロード・Import・初期化）: Board が渡す検査の関数で、次の条件をすべて満たすことを確かめる。1 つでも満たさなければ、状態を変える前に拒否する（要件 HIS-05）。
    1. 門が「開」である（最新位置で、「Reset が要る」でない。普通の変更の検査）
    2. CPU が止まっている
    3. 対象のファイルが開かれていない（アップロードのとき）
    4. HostFS の転送の途中でない（アップロードのとき。デバイスが入力のバッファの数と、出力のバッファの読んでいない残りを答える）
  - **ポートとデバイスの Reset**: 状態を変えるポートの操作（DATA の読み出しと、すべての書き込み）と、HostFS のデバイスの `reset()` は、状態を変える前に門を確かめる。CPU の実行は門が「開」のときしかデバイスに届かない（過去位置は再生で I/O を出さず、CPU を直接動かす道も門で止まる）ので、これに当たるのは core の利用者が `board.io` などを直接呼んだときだけになる。状態を変えないポートの読み出し（STATUS など）は、どの状態でも許す。HostFS は `DeviceChange` を出さないので、`handleDeviceChange` の最後の守りに頼れないため、入口で止める。
  - 全体の置き換え（Import・初期化）は、開いているハンドルの有無によらず、成功したらハンドルと転送の状態をすべて捨て、OS を再起動して履歴を消す。アップロードは、開かれていないファイルだけを変え、ほかのハンドルとその位置を変えない。

### 7.2 Z80-Lens への要求（Stage 4 の下書き）

（要件 REL-06。Phase 2 の着手時に、Z80-Lens の `docs/requirements.md` の Stage 4 の節と `docs/architecture.md` へ移す）

| ID | 要求 | Phase |
|---|---|---|
| Z-01 | `BoardMode` に `'lrexos'` を足す。全域 RAM、UART・LED・DIP・7 セグメント・HostFS（`0x40`–`0x4F`）をつなぎ、ディスクとキー入力はつながない。履歴の方針は `'forbid'`（7.1） | 2 |
| Z-02 | 履歴の分岐の禁止（7.1 の方式 B。門（AD-14）と 3 つの状態、部品の直接の変更の検査、内部の道の分離、`changeListener` の付け替えの制限、ポートの固定、`History.clear()`・`reset()` の検査、再生の失敗の後の「Reset が要る」状態と立て直しの道を含む）。Standard・CP/M は今の動きのまま | 2 |
| Z-03 | HostFS のデバイス（`src/core/devices/host-fs-device.ts`）: ポートとレジスタ、コマンドの振り分け、エラーの状態。ファイルの中身は、core に定義する同期のサービスの型（`HostFsService`）を通して扱う。`DeviceChange` を出さず、History の対象に入れない。状態を変えるポートの操作と `reset()` は Board が渡す検査を先に呼ぶ（AD-10）。転送の途中かを答える。Board の Reset でハンドルとレジスタを初期化する | 2 |
| Z-04 | `src/hostfs/`（純粋 TS。core の公開の型だけを import）: ファイルの木・上限・パスの検証・ハンドル・予約のディレクトリ（`'lrexos'` モードでは `/dev`。`hostfs-protocol.md` 3.5）・`HostFsService` の実装・FS イメージ（JSON）の読み書きと検査。層の境界のテストに加える | 2 |
| Z-05 | ビルド済みの LrexOS の取り込み: `os/lrexos/`（成果物とマニフェストだけ。ソースは置かない）、取り込みの道具（マニフェストのハッシュを確かめる）、`src/roms/lrexos/`（`?raw` で読み、CP/M と同じく遅延ロード） | 5a |
| Z-06 | 画面: モードの名指し（S3c-10 の一覧: `url-mode`・`ModeToggle`・`ModeShell`・Workbench の作り方）、lrexos モードの Reset（OS を置き直し、HostFS を初期化）、ターミナルの Ctrl+D（lrexos モードだけ）、ファイルの画面、変更の表示と確認、過去位置の注意、日英の文言 | 5a |
| Z-07 | 解説の層（`src/explain/state.ts`）: lrexos モードの番地の領域（0 ページ・アプリ・OS）とポート（HostFS）。システムコールの解説は必須としない | 5a |
| Z-08 | MCP は Standard モードだけのまま変えない | — |
| Z-09 | テスト: HostFS の単体、プロトコル、方式 B の要求（R1〜R12 と、7.1 の棚卸しの表の各入口。少なくとも過去位置での `History.clear()`・`reset()`、`board.io.read(0x42)`・`board.io.write(0x40, 0x01)`・`board.io.write(0, 65)`・`board.io.attach()`、`board.uart.write()` などデバイスの `read`・`write`・`reset()`、HostFS の `reset()`、`board.cpu.step()`・`advance()`・`setState()`・`loadPackedState()`、`board.memory.write()`・`load()` の拒否で、PC・レジスタ・RAM・デバイス・HostFS・履歴が変わらないこと。状態を変えない読み出しと `takeOutput` は通ること。再生の失敗の後に、`advance`・`step`・`runBatch` と外からの入力が拒否され、Board の Reset（lrexos モードの OS の置き直しを含む）は通り、RAM・PC・HostFS のハンドルと転送の状態・履歴が初期化されてから新しい命令を実行できること。立て直しの途中で例外が出たら「Reset が要る」のままであること。「Reset が要る」の間、`History.clear()`・`reset()`・`setRecording()` とホスト側の変更が拒否され、`runBatch` が HALT・ブレークポイントの判定より先に拒否されること。別の `History` を作って Board のデバイスを渡しても、その `setRecording(false)` を呼んでも、知らせ先が変わらないこと。`memory.load()` と `loadProgram()` の引数の getter から `seek()` を呼んでも、過去位置で状態が変わらないこと。R6 は `'forbid'` の門と `DiskController` の部品の単体で確かめること）、転送の途中のアップロードの拒否、モード、画面、Import の検査、Standard・CP/M の回帰と既存の 4 MHz の性能の確認、`check:dist` | 2〜5a |
| Z-10 | lrexos モードの履歴の容量の見直し（既定 10,000 命令。256 B の転送 1 回で 256 命令分を使う） | 5a |

### 7.3 Z80-Lens の開発の進め方と版

- **AD-12** Z80-Lens は main への push で公開サイトに出る。要件 REL-07 を守るため、次のように分ける。
  - Phase 2〜4: core と `src/hostfs/` の変更（Z-01〜Z-04）は main に入れてよい。lrexos モードは URL からも画面からも選べないので、利用者には見えない。Standard・CP/M の回帰テストで変わらないことを確かめる。
  - Phase 5a: 画面の変更（Z-05〜Z-07）は main とは別のブランチで進め、Phase 5a の完了条件を満たしてから main に入れる。
  - Z80-Lens 自体の画面の改善（Z80-Lens の要件書の Stage UI-1〜UI-3、v1.8.0〜v1.10.0）は、REL-07 の外なので、この分け方の対象ではない（Z80-Lens の進め方で main に入る）。
- **AD-13** 版の対応は次のとおりとする。

| LrexOS | Z80-Lens | 中身 |
|---|---|---|
| v0.1.0〜v0.4.0（Phase 1〜4） | 版を上げない（core の変更は main に入るが公開の機能は変わらない） | — |
| v0.5.0（Phase 5a） | **v2.0.0**（Stage 4 の完成） | lrexos モードを公開。LrexOS v0.5.0 を取り込む |
| v1.0.0（Phase 6） | v2.1.0 | 取り込む LrexOS を v1.0.0 に更新 |

## 8. 2 つのリポジトリの連携

```text
lrexos                                         Z80-Lens
  z80-lens.ref（SHA）──── CI で取り出す ────▶ src/core・src/loader・src/hostfs
  tests/z80/*.test.ts ── @z80-lens/* で import ─┘
  make dist → build/dist/ ── 取り込みの道具 ──▶ os/lrexos/（成果物＋マニフェスト）
                                                 src/roms/lrexos/ が遅延ロード
```

- `z80-lens.ref` は、lrexos の変更が新しい Z80-Lens の機能を必要とするときに更新する（その Z80-Lens の変更が先に main に入っていること）。
- 取り込みの道具は、マニフェストの SHA-256 と実際のファイルが一致しない場合は取り込まない（要件 REL-04）。
- HostFS のプロトコルの版は、ゲストが GET_VERSION で確かめる（要件 HFS-07）。プロトコルを変えるときは版を上げ、両方を同時に更新する。

## 9. 履歴との整合のまとめ

（要件 第 16 章）

| 操作 | 過去位置 | 最新位置 | 守る場所 |
|---|---|---|---|
| 記録済みの Step / Run | 再生（I/O を出さない） | 実行 | History（既存） |
| UART・DIP などの入力 | 拒否（状態を変える前） | 許可 | デバイスの入口（門。AD-14）＋ UI・MCP の入口 |
| Reset・プログラムの読み込み・記録の切り替え | 拒否（UI は先に最新位置へ戻す） | 許可 | Board・History ＋ UI |
| HostFS の一覧の閲覧 | 許可（最新の状態） | 許可 | ファイルの画面 |
| HostFS のダウンロード・Export | CPU の停止中だけ許可（最新の状態） | CPU の停止中だけ許可 | ファイルの画面 |
| HostFS へのアップロード | 拒否 | CPU の停止中、対象が開かれていない、転送の途中でないとき（「Reset が要る」の間は拒否） | Board が渡す検査（AD-10） |
| Import・初期化 | 拒否 | CPU の停止中。ハンドルと転送の状態を捨て、OS を再起動し、履歴を消す（「Reset が要る」の間は拒否） | Board が渡す検査 |
| HostFS の状態を変えるポートの直接の操作・HostFS のデバイスの Reset | 拒否（状態を変える前） | 許可 | HostFS のデバイスの入口（AD-10） |
| HostFS の状態を変えないポートの読み出し（STATUS など） | 許可（最新の値） | 許可 | — |
| 履歴の消去（`History.clear()`・`reset()`） | 拒否 | 許可 | History（7.1） |
| CPU・メモリ・デバイスの部品を直接呼び、状態を変える操作（`board.cpu.step()`・`board.memory.write()`・`board.uart.write()`・`board.uart.reset()` など） | 拒否（状態を変える前） | 許可 | 門（AD-14） |
| 状態を変えない読み出し・UART の `takeOutput` | 許可 | 許可 | — |
| 再生の失敗の後（門が「Reset が要る」） | — | 実行・入力・部品の直接の変更・履歴の消去・記録の切り替え・ホスト側の変更を拒否。Board の Reset は許し、初期化を終えてから「開」にする | 門・Board（7.1） |

- HostFS は巻き戻さない。過去位置を見ている間も最新の状態のまま（要件 HIS-04）。
- 過去位置で記録を再生している間、ゲストの CPU とメモリは過去の状態だが、HostFS は最新の状態になる。最新位置に着けば、両者はふたたびそろう。この間に分岐が起きないことを、方式 B が保証する。

## 10. Phase ごとの作業

（要件 第 20 章の内容を、作業の順に並べた）

| Phase | 主な作業（順に） | 主なテスト |
|---|---|---|
| 1 | リポジトリの骨組み（ディレクトリ・Makefile・VERSION・package.json・CI）→ `arch/z80`（0 ページ・起動・補助関数）→ ボードのコンソール → tty・エラーの文・行の解析・`help`・`echo`・`reboot` → 大きさの検査 → `prototypes/phase0/` を消す | ホストの C（行の解析・tty）、Z80（起動の表示・プロンプト・行の編集・Ctrl-C・`reboot`）、スタックと大きさ |
| 2 | Z80-Lens: Stage 4 の要件を追記 → 方式 B（Z-02）→ `HostFsService` と `src/hostfs/`（Z-04）→ HostFS のデバイス（Z-03）→ `'lrexos'` モード（Z-01）。lrexos: `z80-lens.ref` を更新 → `bios_fs_*` と転送 → `fs/path.c`・`fs.c` → FD の表 → `cd`・`pwd` | Z80-Lens: HostFS の単体・プロトコル・R1〜R12・回帰。lrexos: 境界の長さの転送、ファイルとディレクトリの操作、パス |
| 3 | `include/lrexos` の約束 → RST 08h の入口と振り分け → LRX と `lrx-builder` → ローダー → `crt0` と libc → `hello`・`ls`・`cat` → `fs-image`（`/bin` を入れた初期 FS） | ABI、システムコール、ポインタの検査、不正な LRX の拒否、資源の解放 |
| 4 | リダイレクト → `/dev` のデバイス → `cp`・`rm`・`mkdir`・`uname` → エラーの統一 → 操作マニュアル | 要件 TST-02 の 2・3・4・7・9 |
| 5a | Z80-Lens（別のブランチ）: 取り込み（Z-05）→ モードと画面（Z-06・Z-07）→ ファイルの画面 → 履歴の容量（Z-10）→ ブラウザーでの確認 → main に入れて v2.0.0 | 要件 TST-02 の 5・8・10、画面、FS イメージの検査の一致 |
| 6 | 変異テスト、性能の測定、異常系、Codex 最終レビュー、README・開発ガイド、リリース | 要件 TST-02 のすべて |

## 11. リスクと対応

（計画 26 章を、Phase 0 で分かったことで更新した）

| リスク | 対応 |
|---|---|
| メモリが足りない | 実測は OS で 9.4 KiB。CI で毎回検査する（2.3）。超えそうなら機能を減らすか配置を見直し、黙って上限を上げない |
| SDCC の制約 | 補助関数を自前で書き、未定義の記号でビルドを止める。共通の部分は SDCC の拡張を使わない |
| CI で SDCC 4.6.0 を手に入れられない | 公式の配布物を SHA-256 で確かめてキャッシュする。手に入らないときはソースからビルドする手順を残す |
| プロトコルが複雑になる | 15 コマンドを定義し、13 を実装して止める。版で互換を確かめる |
| ホストとゲストのずれ | 起動のたびに RESET を送る。アップロードは最新位置・停止中・開かれていない・転送の途中でないときだけ。全体の置き換えは最新位置・停止中のときだけで、ハンドルと転送の状態を捨てて OS を再起動する |
| HostFS と履歴のずれ | 方式 B で分岐を止める。履歴の消去と、部品（CPU・メモリ・デバイス・HostFS のポート）の直接の変更も門で拒否し、再生に失敗したら Reset まで止める。再生で I/O が出ないことをテストで保証する |
| 履歴の容量 | 転送が履歴を多く使う。Phase 5a で容量を見直す（Z-10） |
| 2 つのリポジトリの版のずれ | `z80-lens.ref` の SHA、マニフェストのハッシュ、プロトコルの版の 3 つで確かめる |
| 公開サイトへの影響 | Phase 5a まで lrexos モードを画面に出さない（AD-12）。回帰テスト |
| Ctrl-C で止まらないアプリ | 割り込みを使わない設計の制約として文書に書き、Reset で戻す |
| アプリが OS を壊す | 制約として文書に書く。Reset で OS を置き直す。予期しない RST で止める（AD-04） |
| ページの終了で変更が失われる | 変更の表示と、離れる前の確認 |
| 不正な Import | 大きさ・構造・パスを検査し、全体を拒否する |
| AI が仕様から外れる | 要件の ID・テスト・独立したレビュー（Codex） |
| Z80-Lens への依存 | BIOS とバックエンドを分け、共通の部分をホストでもテストする |
| 規模が広がる | v1.0 の範囲を要件の第 2 章で固定する |

## 12. Phase 0 の後に残る確認

Phase 0 の設計書で決めずに残した項目は無い。0.1 でここに挙げた 4 つは、次の文書で決めた。

| 項目 | 決めた場所 |
|---|---|
| 初期値つきの変数を持つアプリの、イメージと BSS の境界 | `executable-format.md` 6.1・6.2（EF-05、EF-07。確認用のアプリを試作のカーネルで動かして確かめた） |
| LRX の `stack_size` の下限の値 | `executable-format.md` 7 章（EF-06。64 バイト） |
| システムコールごとの引数の検査の順 | `syscall.md` 1.3 と 3 章 |
| 乗除算の補助関数の置き場所 | `abi-z80.md` AB-06 |

- Phase 3 で、本物の crt0・libc・`lrx-builder` を使って、もう一度テストで確かめる（`executable-format.md` 8 章）。

## 13. 設計の判断の一覧

| ID | 判断 | 理由 |
|---|---|---|
| AD-01 | 共通の部分は `-Iinclude` だけでコンパイルし、SDCC の拡張が無いことを CI で検査する | 移植性（要件 BSP-05）を、人の注意ではなく機械で守る |
| AD-02 | OS の領域を固定の境界で 3 つに分ける（コード 20 KiB・変数 3 KiB・スタック 1 KiB） | 番地が版の中で動かず、観察しやすい。実測に対して余裕がある |
| AD-03 | OS のスタックは 1 KiB。テストで 75% を超えたら失敗 | 実測 429 B の 2 倍以上の余裕と、早めの警告 |
| AD-04 | 予期しない RST は、RST の命令の番地を表示して HALT | 壊れた状態で動き続けず、止まった場所を観察できる |
| AD-05 | STATUS の `0xFF` を「HostFS が無い」に使う | 未接続のポートは `0xFF` を返すので、追加の仕組みが要らない |
| AD-06 | 後始末は、すべてのコマンドの後に同じ手順で行う | リダイレクトとアプリの FD を、場合分けなしで漏らさず閉じる |
| AD-07 | 起動の表示から「Booting kernel... OK」などの行を除く | 実際の段階と結び付かない表示を出さない |
| AD-08 | エラーの文を 1 か所に書き、カーネルと libc で共有する | 表示を統一し（要件 ERR-03）、ずれをテストで防ぐ |
| AD-09 | HostFS のエラーのコードを LrexOS のエラー番号と同じ値にすることを推奨する | BIOS の変換が単純になり、観察しやすい |
| AD-10 | HostFS を History の対象に入れず、ホスト側の変更の入口と、状態を変えるポートの操作・デバイスの Reset に、Board が検査を渡す | 要件 HFS-06 と、方式 B の「状態を変える前に拒否」を両立する。`DeviceChange` を出さないデバイスの抜け道を塞ぐ |
| AD-11 | 道具は TypeScript で書き、Node 24 でそのまま動かす | JSON と base64 を短く正確に扱える。依存を増やさない |
| AD-12 | LrexOS のための Z80-Lens の画面の変更は、Phase 5a まで別のブランチで進める | main は公開サイトに直結しているため（要件 REL-07） |
| AD-13 | Z80-Lens v2.0.0 を Phase 5a（LrexOS v0.5.0）で出し、v2.1.0 で LrexOS v1.0.0 を取り込む | Phase 5a の完了条件が「一般の利用者が使える」ため |
| AD-14 | `'forbid'` のボードは、Board が作って各部品に渡す門（開・過去位置・Reset が要る）で、新しい実行と状態の変更を決める。History の再生と Board の Reset は門を見ない内部の道を使う。`board.cpu` などは公開のまま残す | 公開の部品から History を通らずに実行・変更できる道を、外せない 1 つの仕組みで塞ぐ。立て直しの道（Reset）を残す。型を絞ると Z80-Lens のテストの大きな書き換えになり、`'truncate'` の動きも変わるため、門の方式にした |
| AD-15 | カーネルとシェルの内部の宣言は `kernel/kernel.h`・`shell/shell.h` に置き、相対パスで include する。小さな共通の関数は `kernel/klib.c` に集める | 内部の関数をアプリから見える `include/lrexos/` に出さない。include のパスを増やさない |
| AD-16 | `VERSION` は、開発中の Phase が出す版にする。開発中の印は付けない | 起動の表示と `uname` の形を、版によって変えない |
| AD-17 | `external/z80-lens` は、手元では `make link` が作る作業コピーへのリンク、CI では `z80-lens.ref` の SHA。手元で使う層が違えば警告を出す | 2 つのリポジトリを同時に直せる。固定した版での合格は CI が確かめる |
| AD-18 | 行は、その場で区切る。行の誤りは、左から読んで最初に確かになった 1 つを `lrex: <文>` で出す（5 種類） | 別のバッファが要らない。どの誤りが出るかが一意に決まる（要件 ERR-05）。何が誤りかを、エラー番号の文より具体的に伝える |
| AD-19 | `help` は、その版で使えるものだけを載せる | 使えないコマンドを見せない。版ごとの表示が、そのまま確かめられる |
| AD-20 | `reboot` は、受信してまだ読んでいない文字を捨ててから起動し直す | Enter が CR LF のときに、残った LF でプロンプトが 2 つ出るのを防ぐ |
| AD-21 | 道具が画面とファイルに出す文は、英語（ASCII）とする | CI の記録や、ほかの道具から読むときに、文字コードの違いで崩れない |

## 付録 A. Phase 0 の技術検証の記録

Step 1 で、使い捨ての試作（`prototypes/phase0/`。Phase 1 で消す）を使って確かめた。Z80-Lens は `5cde5d0`（v1.7.0）で、本体には何も変更していない。

### A.1 1e: 2 つのリポジトリのテストの連携

- lrexos の Vitest から、Z80-Lens の `src/core` を直接 import して動く（`@z80-lens/*` → `external/z80-lens/src/*`）。Z80-Lens のビルドや公開のパッケージは要らない。
- Z80-Lens のソースを含めて、strict の型検査が通る。
- `cpm` モードのボードに、ポート `0x40`〜`0x4F` の試作のデバイスを取り付けられる（既存のポートと重ならない）。

### A.2 1a: SDCC 4.6.0（`-mz80`、sdcccall(1)）の呼び出し規約

| 項目 | 実測 |
|---|---|
| 引数 | 1 番目: 8 ビットは A、16 ビットは HL。2 番目: 16 ビットは DE（1 番目が A なら 8 ビットは L）。3 番目以降はスタック |
| スタックの引数 | **呼ばれた側が取り除く** |
| 戻り値 | 8 ビットは A、16 ビットは DE |
| 呼ばれた側が保つレジスタ | **IX だけ**（BC・DE・HL・IY は呼んだ側が保つ） |
| `main(int argc, char **argv)` | HL=`argc`・DE=`argv` で受け取れる。warning 323（main should be void main(void) or int main(void)）が出る |
| ポート | `__sfr __at(0x40)` で `out (0x40),a` / `in a,(0x40)` |
| `--nostdlib` で要る補助関数 | `__mulint`・`__divuint`・`__moduint`（16 ビットの乗除算。10 での割り算も）、`__mullong`・`__divulong`、`___sdcc_enter_ix`（`--opt-code-size`）、`___sdcc_call_iy`（関数ポインタの呼び出し）、`___memcpy`（構造体の代入） |

- 補助関数が足りないと link は exit 1 で失敗するが、`.ihx` が残る（Step 9 で確かめ直した: `.noi`・`.map`・`.lk` も残る）。リンクの規則で消す（5.1）。
- 補助関数は SDCC の（GPL の）ソースを写さず、約束（レジスタの受け渡し）だけを確かめて自前で書いた。
  - `___sdcc_enter_ix`: `pop hl / push ix / ld ix,#0 / add ix,sp / jp (hl)`（HL を壊す）
  - `___sdcc_call_iy`: `jp (iy)`
  - `___memcpy`: HL=先、DE=元、長さはスタック（呼ばれた側が取り除く）、DE=先を返す
- 試作の OS は、乗除算を使わずに書けた（10 進の変換は引き算）。要った補助関数は、`___sdcc_enter_ix`（`--opt-code-size` の関数の入口。3 つのファイルの 12 か所で呼ばれた）・`___sdcc_call_iy`・`___memcpy` の 3 つ。
- `--opt-code-size` の効果は、試作の OS で 80 B（9,043 → 8,963 B、約 0.9%）だけ。
- アプリ → `RST 08h` → カーネル → `exit` → シェル、のシステムコールの全経路が動いた（A.5）。

### A.3 1c: HostFS の転送（`INIR` / `OTIR`、1 回 256 バイトまで）

- 長さ 0・1・255・256・257・512・1000 バイトの読み書きが、すべて正しい。長さ 0 では転送の命令を実行しない。
- 分け方: 端数（1〜255）を先に B=端数で送り、残りを B=0（256 バイト）で送る。
- B は端数か 0 になるが、ポートは常に `0x42` だった。CPU は C だけを渡し、PortIOBus も下位 8 ビットで決める。CPU の I/O の記録と、バスへの 16 ビットの番地（`0x1242` など）の両方で確かめた。
- READ の約束（要求より長い長さを返したら EIO、エラーのときはデータを読まない、0 は EOF、短ければそこで止める）が、試作で実装できた。
- 速さ（4 MHz、16 KiB）:

| 方法 | T ステート | 時間 | 速さ |
|---|---:|---:|---:|
| `INIR` だけ（理論値と一致） | 345,265 | 86.3 ms | 185.4 KiB/s |
| READ の手順を含む（256 B ずつ） | 398,807 | 99.7 ms | 160.5 KiB/s |

  手順の分は、256 B の READ 1 回あたり約 840 T（全体で約 15.5% 増し）。

### A.4 1d: 履歴の分岐の禁止（D4）

**前半: 今の Z80-Lens の動き（変更なし）**

- 過去位置からの Step / Run（再生）では、HostFS の形の試作のデバイスの read / write を一度も呼ばない。メモリも最新と一致する。
- 最新位置に着いた後の READ は、普通に実行される。
- 危険の再現: 過去位置で UART に入力すると履歴が切り詰められ（分岐）、同じ READ がもう一度発行されて、結果が変わる。

**後半: 分岐を禁止する 2 つの方式の比較**

作業用の複製に両方を実装し、同じ要求のテスト R1〜R12 で比べた。

- 方式 A（適用してから `undo()`）: `handleDeviceChange` で、禁止なら変化を `undo()` してから例外を投げる。
- 方式 B（状態を変える前に拒否）: 7.1 のとおり。

| 要求 | 方式 A | 方式 B |
|---|---|---|
| R1〜R4 UART の受信、Break（印の有無の 2 通り）、DIP の切り替え | 拒否 | 拒否 |
| R5 DIP に同じ値を置く（変化なし） | **拒否できない**（変化が無いので気づけない） | 拒否 |
| R6 ディスクの交換 | 例外にはなるが、**ディスクの中身（`0xE5` → `0x00`）と版の番号が変わったまま残る** | 拒否（何も変わらない） |
| R7 HostFS の形のもの（`DeviceChange` を出さない）にホストがファイルを置く | **気づけない** | 拒否 |
| R8〜R10 記録の停止、Reset、読み込み | 拒否 | 拒否 |
| R11 最新位置の入力と、記録の再生 | 動く | 動く |
| R12 既定（`'truncate'`）は今までどおり | 変わらない | 変わらない |

- Z80-Lens の全テスト: 元は 238 ファイル・9,690 件。方式 A は R5・R6・R7 の 3 件が失敗した。**方式 B は 239 ファイル・9,702 件がすべて通り**、型検査と lint も通った。
- 方式 B の変更は `src` の 10 ファイル・約 81 行（テストは別に 166 行）。
- 採用は **方式 B**（D4 の指示「副作用が残らない方を採用する」による）。

### A.5 1b: 常駐部分の骨格

起動 → シェル（組み込みコマンド・リダイレクト・デバイスファイル）→ HostFS から LRX を読んで実行 → システムコール → 終了してシェルへ戻る、までを一通り作り、`cpm` モードのボードで動かした。HostFS はテスト側の模型（13 のコマンドのうち、試作に要る 10）。

確かめたこと:

- 起動してプロンプトを出す。`help`・`cd`（`..` を含む）・`pwd`・`echo` が動く。
- `>`・`>>` でファイルへ書ける（中身は LF のまま）。`echo 255 > /dev/led` で LED が 255 になり、範囲外の 300 では変わらない。
- 無いディレクトリ・無いコマンド・閉じていない引用符で、それぞれの誤りの文を出す。
- `hello a "b c"` が、引数と `uname` の文字列を出してシェルへ戻る。出力を `> /tmp/out.txt` でファイルへ向けられる。
- 終了コード（7）が返り、2 回目も 7 になる（読み込むたびに BSS を 0 にしている）。
- 壊れた LRX（印の違い・長さの不足）は Not executable、大きすぎる LRX は Out of memory になる。
- 何度実行しても、HostFS のハンドルが残らない。

大きさ（`--opt-code-size`。コードは定数を含む）:

| モジュール | コード | 変数 |
|---|---:|---:|
| head（入口・BIOS・補助関数） | 211 | 6 |
| kernel（シェル・組み込みコマンド） | 1,684 | 298 |
| tty | 294 | 128 |
| device（`/dev`） | 734 | 0 |
| fd | 1,334 | 56 |
| bios_fs（HostFS） | 866 | 0 |
| program（LRX・システムコール） | 1,491 | 0 |
| path | 735 | 0 |
| parse | 951 | 0 |
| util | 623 | 0 |
| hostfs_xfer | 40 | 0 |
| **合計** | **8,963** | **488** |

- OS のスタックの最大: **429 B**（`0xF400`〜`0xFFFF` を `0xAA` で埋めて測った。`hello` の実行中のシステムコールを含む）。CP/M モードの OS（最大 61 B）より多いのは、アプリの実行中もシェルの呼び出しが OS のスタックに残り、その上でシステムコールが動くため。
- 起動からプロンプトまで 34,315 T（8.6 ms）。`hello` の行を打ってからプロンプトに戻るまで 88,577 T（22.1 ms。321 B の LRX の読み込みを含む）。
- 見込み: v1.0 の常駐部分は、残りの機能を足してもコードで 10〜12 KiB ほどで、16 KiB の目標に収まる。
- 共通の部分（path・parse・util）は、ホストの C コンパイラ（`-std=c99 -Wall -Wextra -Werror -pedantic`）でもそのまま通る。

## 付録 B. Codex 設計レビューの記録

### B.1 実施

- 日付: 2026-12-18。道具: Codex CLI 0.177.4（`codex exec -s read-only`。ファイルを変えない設定）。指示: `docs/codex-review-prompt.md` の「Phase 0 の設計レビュー」。
- 単位 1: `requirements.md` 0.3 を計画書 v0.4 と照合。単位 2: `architecture.md` 0.1 と `hostfs-protocol.md` 0.1 を、要件・試作・Z80-Lens のソース（`5cde5d0`）と照合。
- 結果: 単位 1 は Critical 1・Major 7・Minor 4、単位 2 は Critical 5・Major 8・Minor 3。合わせて 28 件。
- Z80-Lens のソースに関わる指摘（2-C01・2-C02・2-M02）は、Claude が該当のソース（`history.ts` の `clear()`・`reset()`、`board.ts` の公開の `io`、`uart.ts` の `sendBreak` と制御のビット）を読んで確かめた。ほかは文書の記述どうしの照合で確かめた。
- Codex は、SDCC の再ビルド、Vitest の再実行、方式 B の 9,702 件の再現、付録 A の実測値の再測定はしていない（静的な照合だけ）。付録 A の値は、Phase 0 の試作で Claude が測ったものである。

### B.2 裁定

裁定の「採用」は指摘のとおりに直したもの、「採用（方針を選んだ）」は直し方の案のうち 1 つを選んだもの。

| ID | 重要度 | 指摘 | 裁定 | 反映先 |
|---|---|---|---|---|
| 1-C01 | Critical | HIS-05 に、計画 19・20.3 の「HostFS の転送の途中でない」の条件が無い | 採用 | 要件 HIS-05・TST-02 の 8、AD-10、プロトコル 8 章 |
| 1-M01 | Major | 容量の不足で、TRUNCATE した内容が守られるかが決まっていない | 採用（方針を選んだ: 置き換えの仕組みは持たず、書けたところまで残す） | 要件 FS-06・TST-02 の 3 |
| 1-M02 | Major | `/dev/dip` の短い読み出しで値の一部を失う | 採用 | 要件 DEV-03 |
| 1-M03 | Major | 過去位置の Export が「停止中」を求めておらず、UI-06 と食い違う | 採用 | 要件 HIS-05、9 章の表 |
| 1-M04 | Major | 計画 11.3 のブラウザーの制約（選んだファイルだけ、ホストのパスを出さない）が無い | 採用 | 要件 UI-12 |
| 1-M05 | Major | HFS-08 の「4 MHz を保つ」が計画より強く、合否を決められない | 採用（方針を選んだ: 既存の性能の回帰は合否、lrexos モードは目標と測定） | 要件 HFS-08・B.2、プロトコル 10 章 |
| 1-M06 | Major | 複数のエラーに当たるときの優先が決まっていない | 採用 | 要件 ERR-05、3.4、プロトコル 4.0・3.4・各表 |
| 1-M07 | Major | `ls /` に `/dev` が出ない場合と、`/dev` がファイルの Import が扱われていない | 採用（方針を選んだ: FS イメージは `/dev` を空のディレクトリとして持つ） | 要件 DEV-01・UI-05、プロトコル 9.3 の 11 |
| 1-m01 | Minor | B.2 に ERR-02・UI-07 が無い。FS-02 に〔新〕が無い | 採用 | 要件 FS-02・B.2 |
| 1-m02 | Minor | FS-09 の「何度でも」が FD とハンドルの上限と食い違う | 採用 | 要件 FS-09、HP-04 |
| 1-m03 | Minor | 付録 C に計画 5 章の Vitest と、計画 12 章の FS-01 が無い | 採用 | 要件 BLD-01・TST-03・付録 C |
| 1-m04 | Minor | 「外部コマンド 7 本と hello」は「hello を含む 7 本」 | 採用 | 要件 SYS-07・BLD-02、5.1 |
| 2-C01 | Critical | 公開の `History.clear()`・`reset()` で分岐の禁止を抜けられる | 採用 | 7.1、9 章、Z-02・Z-09 |
| 2-C02 | Critical | `board.io` からの HostFS のポートの直接の操作が、過去位置で状態を変える | 採用 | AD-10、Z-03・Z-09、9 章、プロトコル 8 章・11 章 |
| 2-C03 | Critical | `stack_size` が 0・1 の LRX が検査を通り、起動の時にイメージを壊す | 採用（下限の値は `executable-format.md` で決める） | 2.4、5.2 |
| 2-C04 | Critical | 分けた WRITE の途中の ENOSPC で、書けた長さを失う | 採用 | プロトコル HP-11・11 章、要件 FS-06・TST-02 の 3 |
| 2-C05 | Critical | リダイレクトの途中の失敗で `command_cleanup` を通らず、FD 0 が残る | 採用 | 3.2 |
| 2-M01 | Major | システムコールの番号を、ブロックの検査より先に読む | 採用 | 3.4 |
| 2-M02 | Major | Ctrl-C の `0x03` を確実に取り除けない（先頭とは限らない、満杯なら入らない） | 採用（方針を選んだ: 受信 FIFO を空にする） | 3.6、要件 CON-05 |
| 2-M03 | Major | あふれの印の消し方と、あふれの後の RENAME・RMDIR の結果があいまい | 採用 | プロトコル 3.1・4.0・4.12 |
| 2-M04 | Major | 転送の途中の RESET が、HFS-05 の「エラー」と合わない | 採用（方針を選んだ: リセットはエラーにせず、記録する） | 要件 HFS-05、プロトコル HP-12 |
| 2-M05 | Major | パスの誤りの表の不足（途中の名前がファイル）、空のパス、OPEN の誤りの優先 | 採用 | プロトコル 3.3・3.4・4.4〜4.11 |
| 2-M06 | Major | FS イメージの検査に、型・重複したキー・数値の精度・base64・サロゲートの決まりが無い | 採用（方針を選んだ: `JSON.parse` の解釈を明記し、型と base64 とサロゲートを検査する） | プロトコル 9.3・HP-13 |
| 2-M07 | Major | 往復のテストの期待が、正規でない入力で成り立たない | 採用 | プロトコル 11 章 |
| 2-M08 | Major | BLD-05 のリンカーのマップの検査が設計に無い | 採用 | 2.3、5.2 |
| 2-m01 | Minor | `program_exit` で `kernel_sp` を 0 に戻す記述が無い | 採用 | 3.5 |
| 2-m02 | Minor | プロトコルの対象の要件に FS-09 が無い | 採用 | プロトコル 0 章・HP-06 |
| 2-m03 | Minor | アップロードと全体の Import のハンドルの扱いの記述が食い違う | 採用 | AD-10、プロトコル 8 章 |

- 不採用は無い。
- 「方針を選んだ」の 6 件（1-M01・1-M05・1-M07・2-M02・2-M04・2-M06）は、利用者の確認を受ける。

### B.3 再レビュー

- 日付: 2026-12-18。道具と設定は B.1 と同じ。指示: `docs/codex-review-prompt.md` の「Phase 0 の設計の再レビュー」。単位 R1（要件）と単位 R2（設計・プロトコル）で、B.2 の 28 件の反映を確かめ、新しい問題を探した。
- 反映の判定: R1 は担当 15 件のうち解決 12・一部 3、R2 は担当 21 件のうち解決 19・一部 2。未解決は無い。「一部」は、R1 の 1-M05・1-M06・1-M07 と、R2 の 1-M06・2-C01（1-M06 は両方が一部とした）で、残った部分を下の新しい指摘として直した。
- 新しい指摘: R1 は Major 4・Minor 3、R2 は Critical 2・Major 2・Minor 2。R1-M03 と R2-M01、R1-M04 と R2-M02 は同じ問題なので、11 件になる。
- R2-C01・R2-C02 は、Codex が Z80-Lens をメモリの上で動かして確かめた。Claude もソースで確かめた（`history.ts` の `advance()` が再生の失敗で `abandon()` → `clear()` を呼ぶ、`board.ts` が `readonly cpu: Z80Cpu` を公開し、`Z80Cpu.advance()` は History を通らない）。
- 方針を選んだ 6 件（B.2 の末尾）は、R1 と R2 が、それぞれ担当の 3 件（R1: 1-M01・1-M05・1-M07、R2: 2-M02・2-M04・2-M06）を妥当と判断した。1-M01 には「容量の不足で `cp` が途中で止まったら失敗で終わる」テストの追加、2-M02 には先に打った文字を捨てることを利用者向けの説明にも書くことが勧められた（前者は要件 TST-02 の 3 に入れた。後者は Phase 4 の操作マニュアルで書く）。

| ID | 重要度 | 指摘 | 裁定 | 反映先 |
|---|---|---|---|---|
| R2-C01 | Critical | 再生の失敗で履歴を捨てた後、過去の CPU の状態から新しく実行できる。`Uart.reset()` などデバイスの `reset()` を直接呼ぶと、再生を失敗させられる | 採用 | 7.1（デバイスの Reset・再生の失敗）、9 章、Z-02・Z-09、要件 HIS-02 |
| R2-C02 | Critical | 公開の `board.cpu` の `step()`・`advance()` で、History を通らずに命令を実行できる | 採用（方針を選んだ: 型を絞らず、実行の禁止の印で拒否する） | 7.1・AD-14、9 章、Z-02・Z-09、要件 HIS-02 |
| R1-M01 | Major | HFS-05 の「容量の不足はエラー」が、一部を受け取った WRITE の成功と食い違う | 採用 | 要件 HFS-05 |
| R1-M02 | Major | HFS-08 の測定と合否を、MSR-02 から特定できない | 採用 | 要件 MSR-02 |
| R1-M03・R2-M01 | Major | パスの形の誤りが複数あるときの優先が決まらない | 採用 | プロトコル 3.3・11 章 |
| R1-M04・R2-M02 | Major | ポートからの操作で `/dev` の中に作れ、Export したイメージを Import できなくなる | 採用（方針を選んだ: 予約のディレクトリの中に作る操作を EINVAL にする） | プロトコル 3.5・4.4・4.10・HP-14・11 章、Z-04、要件 UI-05 |
| R1-m01 | Minor | ホスト側の変更の要約（要件の付録 A、11 章のリスク）に古い条件が残る | 採用 | 要件 付録 A、11 章 |
| R1-m02 | Minor | HFS-05・UI-05 の〔新〕と付録 B.2、FS-06 の要約が今回の具体化に合っていない | 採用 | 要件 HFS-05・UI-05・B.2 |
| R1-m03 | Minor | CON-05 の Break の説明が、FIFO が満杯のときを含まない | 採用 | 要件 CON-05 |
| R2-m01 | Minor | 9 章の表が、状態を変えないポートの読み出しまで拒否するように読める | 採用 | 9 章、AD-10、プロトコル 8 章 |
| R2-m02 | Minor | エントリーが無い正規の形が、`/dev` を必須にした検査と両立しない | 採用（汎用の書き出しの規則として残し、往復のテストから外す） | プロトコル 9.2 |

- 不採用は無い。
- 「方針を選んだ」の 2 件（R2-C02・R1-M04）は、利用者の確認を受ける。

### B.4 再レビュー（2 回目）

- 日付: 2026-12-18。道具と設定は B.1 と同じ。指示: `docs/codex-review-prompt.md` の「Phase 0 の設計の再レビュー（2 回目）」。単位 Q1（履歴の分岐の禁止）と単位 Q2（要件・プロトコルと文書どうしの整合）で、B.3 の 11 件の反映を確かめ、新しい問題を探した。
- 反映の判定: Q1 は担当 3 件のうち解決 1・一部 2（R2-C01・R2-C02）、Q2 は担当 8 件のすべてが解決。未解決は無い。「一部」の残りは、下の Q1-C01・Q1-M01 として直した。
- 新しい指摘: Q1 は Critical 1・Major 3、Q2 は Major 2・Minor 3。合わせて 9 件。
- Q1 の指摘は、Codex が Z80-Lens をメモリの上で動かして確かめた（`cpu.loadPackedState` で過去位置の PC が変わる、`board.io.write(0, 65)` で送信バッファが変わる、`board.io.attach` で割り当てが変わる）。Claude もソースで確かめた（`board.ts` の `loadProgram` → `reset` の順、`z80.ts` の公開の `loadPackedState`、`uart.ts` の公開の `changeListener` と、送信の準備のビットが常に 1 であること）。
- 方針を選んだ 2 件（B.3 の末尾）のうち、R1-M04 は Q2 が妥当と判断した（Q1 は担当の外として判断していない）。R2-C02 は、Q1 と Q2 がそれぞれの担当の範囲で妥当と判断した（Q1 は、Q1-M01〜M03 の入口を塞ぐことなどを条件に賛成）。

| ID | 重要度 | 指摘 | 裁定 | 反映先 |
|---|---|---|---|---|
| Q1-C01 | Critical | 再生の失敗の後、立て直しに要る Board の Reset そのものが、足した検査で拒否される | 採用 | 7.1（門の 3 つの状態と内部の道）、9 章、Z-02・Z-09、要件 HIS-02 |
| Q1-M01 | Major | 公開の `Z80Cpu.loadPackedState()` が AD-14 の列挙に無い | 採用 | 7.1（部品の直接の変更・内部の道）、Z-09 |
| Q1-M02 | Major | デバイスの `read`・`write` の直接の呼び出しと、UART の `takeOutput` の扱いが決まっていない | 採用（方針を選んだ: `takeOutput` はどの状態でも許す） | 7.1（部品の直接の変更・ホストへの出力）、9 章、Z-09 |
| Q1-M03 | Major | 公開の `hostInputGuard`・`changeListener` を外から外せる。`board.io.attach` で過去位置でも割り当てを変えられる | 採用（方針を選んだ: 検査を、外せない 1 つの門にまとめる） | 7.1（門・変化の知らせ・Board）、AD-14、Z-02・Z-09 |
| Q2-M01 | Major | OPEN のモードの検査と、途中の名前の探索の優先が、3.4 と 4.4 で食い違う | 採用（各コマンドの表の順を優先） | プロトコル 3.4・4.0・11 章 |
| Q2-M02 | Major | OPENDIR が返すハンドルの番号が決まっていない | 採用 | プロトコル 1 章・4.11・11 章 |
| Q2-m01 | Minor | AD-10 の「どれかに当たれば拒否」と、並べた条件（満たすべき条件）が逆に読める | 採用 | AD-10 |
| Q2-m02 | Minor | HIS-02 が、状態を変えない読み出しまで拒否するように読める | 採用 | 要件 HIS-02、7.1、9 章 |
| Q2-m03 | Minor | 6.3 の READ の例に、EOF のとき `INIR` を避ける分岐が無い | 採用 | プロトコル 6.3 |

- 不採用は無い。
- 「方針を選んだ」の 2 件（Q1-M02・Q1-M03）は、利用者の確認を受ける。Q1-M03 の門は、B.3 の R2-C02 の「実行の禁止の印」を置き換える。

### B.5 再レビュー（3 回目）

- 日付: 2026-12-18。道具と設定は B.1 と同じ。指示: `docs/codex-review-prompt.md` の「Phase 0 の設計の再レビュー（3 回目）」。単位 S1（門）と単位 S2（プロトコルと文書どうしの整合）で、B.4 の 9 件の反映を確かめ、新しい問題を探した。今回は、2 回目の再レビューの時点との差分も渡した。
- 反映の判定: S1 は担当 6 件のうち解決 5・一部 1（Q1-M03）、S2 は担当 3 件のすべてが解決。未解決は無い。
- 新しい指摘: S1 は Major 3・Minor 3、S2 は Major 2・Minor 3。Critical は無い。S1-M02 と S2-M01（「Reset が要る」のホスト側の変更）、S1-m01 と S2-m02（`takeOutput` の例外の明記）は同じ問題なので、9 件になる。
- S1 の指摘は、Codex が Z80-Lens をメモリの上で動かして確かめた（別の `History` を作ると Board の UART の変化が記録されない、`memory.load` の引数の getter から `seek(0)` を呼ぶと過去位置で RAM が変わる、再生の失敗の直後の `runBatch` がブレークポイントで普通に止まる）。
- 方針を選んだ 2 件（B.4 の末尾）: Q1-M03（門）は、S1 が S1-M01〜M03 の対処を条件に賛成、S2 が担当の範囲で賛成した。Q1-M02（`takeOutput`）は、S1・S2 とも賛成した。

| ID | 重要度 | 指摘 | 裁定 | 反映先 |
|---|---|---|---|---|
| S1-M01 | Major | 公開の `History` を別に作ると、Board のデバイスの変化の知らせ先を奪える | 採用 | 7.1（変化の知らせ）、Z-09 |
| S1-M02・S2-M01 | Major | 「Reset が要る」での履歴の消去・記録の切り替え・ホスト側の変更の扱いが、節と文書によって食い違う | 採用 | 7.1（操作と状態の表、検査を 2 つに分ける）、AD-10、9 章、Z-09、要件 HIS-02・HIS-05、プロトコル 8 章・11 章 |
| S1-M03 | Major | 引数の検証の間（getter の中）に履歴の位置を動かすと、入口の検査を抜けられる | 採用 | 7.1（検査の時点）、Z-09 |
| S2-M02 | Major | HIS-02 の「最新の値を返す」が、CPU とメモリにも当たるように読める（過去位置では、その位置の値を返す） | 採用 | 要件 HIS-02 |
| S1-m01・S2-m02 | Minor | HIS-02 に、UART の `takeOutput` の例外が無い | 採用 | 要件 HIS-02 |
| S1-m02 | Minor | 「Reset が要る」での `runBatch` の拒否と、HALT・ブレークポイントの判定の優先が決まっていない | 採用 | 7.1、Z-09 |
| S1-m03 | Minor | 試作の R6（ディスクの交換）を、本番のモードの組み合わせでは作れない | 採用（部品の単体のテストにする） | 7.1、Z-09 |
| S2-m01 | Minor | 6.3 の例に、256 バイトを読んだ後の繰り返しの戻り先が無い | 採用 | プロトコル 6.3 |
| S2-m03 | Minor | 付録 B.3・B.4 が、前の回のレビューの判断の範囲を、実際より広く書いている | 採用 | B.3・B.4 |

- 不採用は無い。今回、新しく方針を選んだものは無い。

### B.6 残りの 4 つの文書のレビュー

- 日付: 2026-12-18。道具と設定は B.1 と同じ。指示: `docs/codex-review-prompt.md` の「Phase 0 の設計レビュー（残りの 4 つの文書）」。単位 T1（`bios.md` 0.1・`syscall.md` 0.2）と単位 T2（`abi-z80.md` 0.1・`executable-format.md` 0.1）を、要件・ほかの設計書・試作・Z80-Lens のソースと照合した。
- 結果: T1 は Critical 2・Major 6・Minor 4、T2 は Critical 1・Major 5・Minor 3。合わせて 21 件。
- Codex が確かめたこと: T1-C02 は、SDCC 4.6.0 でコンパイルして確かめた。T1 の BIOS の部分は、Z80-Lens のソース（UART・LED・DIP のポートとビット）と照合した。T2 は、SDCC に付属するライブラリの記号（`sdnm`）と、試作の保存済みの出力（`.asm`・`.map`・`.lk`）で確かめた（読み取り専用の設定のため、新しいコンパイルはできなかった）。Step 6・7 の実測（型の大きさ、呼び出しの約束の組み合わせ、初期値つきの変数のアプリの実行、21 バイトのスタック）は、Codex は再現していない。これらは Claude が測った値である。
- Claude が確かめたこと: T1-C02（error 85 の再現、`--disable-warning 85` で通ること、`(void)引数;` で警告が出ないこと）、T2-M05（失敗したリンクが `.ihx`・`.noi`・`.map`・`.lk` を残すこと）、T2-m01（試作の 3 つのファイルの 12 か所の `call ___sdcc_enter_ix`）を、SDCC と試作の出力で確かめた。ほかは、文書の記述どうしの照合で確かめた。
- 「選んだ点」への意見: BD-08・SC-05・SC-06・SC-08・SC-10〜SC-12・AB-06・EF-03・EF-05・EF-06 は妥当とされた。EF-07 は、T2-M03 の検査の強化を条件に賛成とされた。`syscall.md` 8 章の `cp` の方法は「変更を推奨」とされた（T1-C01・T1-M01・T1-M02）。

| ID | 重要度 | 指摘 | 裁定 | 反映先 |
|---|---|---|---|---|
| T1-C01 | Critical | `cp` が先を `unlink` した後、作り直す前に Ctrl-C で終わると、先のファイルが無くなる | 採用（方針を選んだ: 開いているファイルを空にして開くと EBUSY にし、`cp` は `unlink` を使わない） | `syscall.md` 3.2・8 章（SC-19）、プロトコル 4.4（HP-04）、要件 FS-09 |
| T1-C02 | Critical | 計画 16.3 の例が、`--Werror` と warning 323 だけを消す設定では、error 85 でコンパイルできない | 採用 | `abi-z80.md` 8.2（AB-07）、`syscall.md` 7.3、5.1 |
| T1-M01 | Major | EBUSY は「先が開かれている」ことを表し、同じファイルの証明にならない（`cp a b < b`） | 採用（T1-C01 と合わせて直した。EBUSY の文のまま出し、「同じファイル」とは書かない） | `syscall.md` 8 章（SC-19） |
| T1-M02 | Major | `cp` の、短い書き込み・読み出しのエラー・`close` の失敗の扱いが決まっていない | 採用 | `syscall.md` 3.5・8 章・10 章 |
| T1-M03 | Major | `close` が失敗すると、FD は空くが HostFS のハンドルが残ることがある。HostFS が EBADF を返すと、FD が残る | 採用（方針を選んだ: FD は必ず空きにする。残ったハンドルの回復の仕組みは足さず、次の起動の RESET に任せる） | `syscall.md` 3.3・3.11（SC-17）、3.5 |
| T1-M04 | Major | `/dev` の一覧の FD の状態（HostFS のハンドルが無いこと、位置）が、FD の表に無い | 採用 | 4.1、`syscall.md` 4.1 |
| T1-M05 | Major | HostFS に渡らないパスでは、正しくない UTF-8 の名前が EINVAL にならない | 採用（方針を選んだ: OS では検査せず、検査の範囲を要件に書く） | `syscall.md` 1.5（SC-20）、要件 FS-02 |
| T1-M06 | Major | CR LF を 1 つの改行として受けるための状態が決まっていない | 採用 | `syscall.md` 4.2（SC-18） |
| T1-m01 | Minor | BD-01 の「`void` か `uint8_t`」に、`bios_info` が当てはまらない | 採用 | `bios.md` 1.1 |
| T1-m02 | Minor | 短い読み書きの理由の説明が、BD-07 と合わない | 採用 | `bios.md` 6.5、`syscall.md` 3.5 |
| T1-m03 | Minor | WRITE の成功で、返った長さが 0 の場合を検出できない | 採用 | `bios.md` 6.4・9 章 |
| T1-m04 | Minor | 要件の付録 D の 6 の、HP-04 の参照先が違う | 採用 | 要件 付録 D |
| T2-C01 | Critical | `k_stat` と `k_open` の間にホストがファイルを差し替えると、古い大きさで検査して、余計なバイトのある LRX を実行する | 採用（方針を選んだ: 開いた後に STAT で大きさを取り直す。BIOS と `k_open` の形を変えない） | `executable-format.md` 4 章（EF-11）、3.3 |
| T2-M01 | Major | 入口の検査（順 14）の `load + image_size` が、16 ビットであふれる | 採用 | `executable-format.md` 4 章・8 章 |
| T2-M02 | Major | 「ブロックと、スタックの SP より上は変わらない」が、結果をアプリのメモリに書く規則と両立しない | 採用 | `abi-z80.md` 5.1・5.2・10 章（AB-03） |
| T2-M03 | Major | `lrx-builder` の検査が、変数の領域どうしの重なりを見逃す | 採用 | `executable-format.md` 6.3、5.2 |
| T2-M04 | Major | 3.3 の戻り先が「`exit` を呼ぶ入口」のままで、`abi-z80.md` 6 章の `main_returned` と合わない | 採用 | 3.3、`abi-z80.md` 4.2、`syscall.md` 6 章 |
| T2-M05 | Major | `.DELETE_ON_ERROR:` だけでは、失敗したリンクが残す複数のファイルを消せない | 採用 | 5.1、`abi-z80.md` 7 章・10 章、付録 A.2 |
| T2-m01 | Minor | 付録 A.2 の「要った補助関数は 2 つ」が、試作の出力（`___sdcc_enter_ix` も呼んでいる）と合わない | 採用 | 付録 A.2 |
| T2-m02 | Minor | システムコールのスタックの「4 バイトだけ」の測り方があいまい | 採用 | `abi-z80.md` 5.2・9 章・10 章 |
| T2-m03 | Minor | 順 18 の `close` が失敗したとき、もう一度閉じるように読める | 採用 | `executable-format.md` 4 章 |

- 不採用は無い。
- 意見として出た追加のうち、終了コードが下位 8 ビットであること（要件 EXE-05）、大きいイメージを分けて読むこと（`executable-format.md` 5 章）、補助関数のテストの組み立て（`abi-z80.md` 10 章）を入れた。「大きな読み出し専用の表は `const` にする」という案内は、Phase 3 のアプリの開発ガイドに書く。
- 「方針を選んだ」の 4 件（T1-C01・T1-M03・T1-M05・T2-C01）は、利用者の確認を受ける。このうち T1-C01 は、要件 FS-09 とプロトコル HP-04 の動きを変える（開いているファイルを TRUNCATE で開けなくする）。
- この回の反映に対する再レビューと、方針へのオーナーの判断は、B.7 に記録した。T1-C01 の「TRUNCATE だけ EBUSY」は、B.7 の U1-C01 で「書き手は 1 つだけ」に置き換えた。

### B.7 残りの 4 つの文書の再レビュー

- 日付: 2026-12-18。道具と設定は B.1 と同じ。指示: `docs/codex-review-prompt.md` の「Phase 0 の設計の再レビュー（残りの 4 つの文書）」。単位 U1（BIOS・システムコール・プロトコル）と単位 U2（ABI・実行形式）で、B.6 の 21 件の反映を確かめ、新しい問題を探した。
- 反映の判定: U1 は担当 12 件のうち解決 10・一部 2（T1-M03・T1-M05）、U2 は担当 10 件（T2 の 9 件と T1-C02）のうち解決 8・一部 2（T2-M02・T1-C02）。未解決は無い。T1-C02 は、U1 が解決、U2 が一部とした。「一部」の残りは、下の U1-M01・U1-m01・U2-M01・U2-m01 として直した。
- 新しい指摘: U1 は Critical 1・Major 3・Minor 2、U2 は Major 1・Minor 3。合わせて 10 件。
- Codex が確かめたこと: T1-C02 と U2-m01 は、SDCC 4.6.0 でコンパイルして確かめた（標準入力から渡し、出力を捨てる形）。U2-m02 と T2-m01 は、試作の保存済みの出力（`hello.map`・`hello.noi`・`.asm`）で確かめた。U2-M01 は、Z80-Lens のソース（RST と `push16`）で確かめた。新しい仕様のローダー・crt0・`lrx-builder` の実行、失敗したリンクの後始末の実行、HostFS の異常な答えの実行は、していない（Phase 1 以降のテストで確かめる）。
- B.6 の方針の 4 件への意見: T1-C01（TRUNCATE を EBUSY）・T1-M05（UTF-8）・T2-C01（開いた後の STAT）は妥当とされた。T1-M03（回復の仕組みを足さない）は、要件 EXE-06 に例外を書くなら妥当とされた。
- オーナーの判断（2026-12-18）: U1-C01 は、「書き手は 1 つだけ」の決まりにする（T1-C01 の「TRUNCATE だけ EBUSY」を置き換える）。U1-M01 は、回復の仕組みを足さず、要件 EXE-06 に例外を書く。

| ID | 重要度 | 指摘 | 裁定 | 反映先 |
|---|---|---|---|---|
| U1-C01 | Critical | `cat a >> a`・`cat < a >> a` が、自分が足した分を読み続け、1 ファイルの上限（1 MiB）まで容量を使う | 採用（オーナーの判断: 同時に開けるのは「読むだけをいくつか」か「書き手を 1 つだけ」。外れる open は EBUSY） | 要件 FS-09、プロトコル 4.4（HP-04・HP-05）・5 章・11 章、`syscall.md` 3.2・5 章・8 章・10 章、`bios.md` 6.3、3.2 |
| U1-M01 | Major | SC-17（HostFS にハンドルが残ることがある）が、要件 EXE-06 と 4.1 の保証と合わない | 採用（オーナーの判断: 回復の仕組みは足さず、要件に例外を書く） | 要件 EXE-06、3.5、4.1、`syscall.md` 3.3・10 章 |
| U1-M02 | Major | `cat f > /dev/led` で、LF で終わらない最後の行の誤りが、後始末の `close` で捨てられる（`cp` と結果が違う） | 採用（`cat` が、出力の FD 1 を自分で閉じて確かめる） | `syscall.md` 8 章・10 章（SC-19） |
| U1-M03 | Major | プロトコルのゲスト側の手順に、WRITE の返った長さ 0 と、ERROR が 0 の失敗を、エラーにしない書き方が残っている | 採用 | プロトコル 6.1・6.2 |
| U1-m01 | Minor | SC-20 の「EINVAL にならない」が、`/dev` の表の「無い名前」の行（作る操作は EINVAL）と合わない | 採用 | `syscall.md` 1.5・10 章 |
| U1-m02 | Minor | `cp a b >> b` と、既存のファイルへの `cp` を途中で終えた場合のテストが無い | 採用 | `syscall.md` 10 章 |
| U2-M01 | Major | 「アプリの領域のメモリは、結果の範囲のほかは変わらない」という約束を、`RST` が積む戻り先の 2 バイトが破る | 採用 | `abi-z80.md` 5.2・5.3・10 章 |
| U2-m01 | Minor | `(void)argc;` だけでは、`argv` の warning 85 が残る | 採用 | `abi-z80.md` 8.2 |
| U2-m02 | Minor | 長さ 0 の初期値の領域の、「範囲の中にある」の判定が決まっていない | 採用 | `executable-format.md` 6.3・8 章 |
| U2-m03 | Minor | 再リンクが失敗したとき、前のビルドの `.lrx` が残る | 採用（方針を選んだ: リンクの失敗で、前の `.lrx` も消す） | 5.1、`abi-z80.md` 7 章・10 章 |

- 不採用は無い。
- 反映の中で決めた細部: `cat` は、最初のエラーで終わる（残りの引数を処理しない）。`cat a > a` は、シェルが `a` を空にした後、`cat` が EBUSY で終わる（0.10 までは、空の出力で成功していた）。
- 意見として出た追加のうち、差し替えのテストを「余計なバイトのあるファイル」で行うこと（`executable-format.md` 8 章）と、`cp a b > b` ではシェルが先に `b` を空にすること（`syscall.md` 8 章）を入れた。
- この回の反映に対する再レビューは、B.8 に記録した。

### B.8 残りの 4 つの文書の再レビュー（2 回目）

- 日付: 2026-12-19。道具と設定は B.1 と同じ。指示: `docs/codex-review-prompt.md` の「Phase 0 の設計の再レビュー（残りの 4 つの文書・2 回目）」。単位 V1（BIOS・システムコール・プロトコル）と単位 V2（ABI・実行形式）で、B.7 の 10 件の反映（コミット `9962dad`）を確かめ、新しい問題を探した。
- 反映の判定: V1 は担当 6 件のうち解決 5・一部 1（U1-M01。下の V1-M01 として直した）、V2 は担当 4 件がすべて解決。未解決は無い。
- 新しい指摘: V1 は Major 4・Minor 3、V2 は Major 1・Minor 3。合わせて 11 件。Critical は無い。
- Codex が確かめたこと: OPEN のフラグの 32 通りを数え上げた（読むだけ 1・書き手 16・不正 15）。`cat`・`cp` とリダイレクトの 10 通りの道を、文書の規則でたどった。V2-M01 は、試作の `hello.noi`・`hello.ihx` の値で反例を作った。warning 85 は、SDCC 4.6.0 でコンパイルして確かめた。CALL・RST・RET の動きは、Z80-Lens のソースで確かめた。新しい仕様の HostFS・ローダー・crt0・`lrx-builder`・Makefile の実行は、していない（Phase 1 以降のテストで確かめる）。
- オーナーが決めた 2 件（B.7 の U1-C01・U1-M01）は、どちらも保てるとされた。Claude Code が選んだ 4 件（リンクの失敗で前の `.lrx` を消す、`cat` は最初のエラーで終わる、`cat` が FD 1 を自分で閉じる、`cat a > a` と `cp a a` の結果）は、どれも妥当とされた。

| ID | 重要度 | 指摘 | 裁定 | 反映先 |
|---|---|---|---|---|
| V1-M01 | Major | EXE-06 の例外が CLOSE だけで、CLOSEDIR の失敗でディレクトリのハンドルが残る場合が抜けている | 採用（方針は変えず、例外の範囲に CLOSEDIR を含めた） | 要件 EXE-06・付録 B.2、3.5（AD-06）、`syscall.md` 3.3・3.11・10 章、プロトコル 11 章 |
| V1-M02 | Major | `cat` が入力を閉じる時点と、入力の `close` が失敗したときの動きが決まっていない（開いたままだと、6 個目のファイルで EMFILE になる） | 採用（1 つずつ開いて閉じる。`close` のエラーも最初のエラーとして扱う。`cp` は先・元の順に閉じる） | `syscall.md` 8 章・10 章（SC-19） |
| V1-M03 | Major | `puts` は失敗の種類を返さないので、「出力の失敗の文を出す」ことができない | 採用（方針を選んだ: libc に `lrx_write_all` を足し、7 本のコマンドの出力はこれで書く。`puts` は計画 16.3 の例のために残す） | `syscall.md` 7.2・7.3・8 章・10 章（SC-21） |
| V1-M04 | Major | `/dev/led` に複数の行を写すと、誤りの行の後の行が出るかどうかが、`write` の分け方（写すバッファの大きさ）で変わる | 採用（方針を選んだ: SC-13 を変え、誤りの行を確定したところで `write` の処理をやめる） | `syscall.md` 4.3・10 章（SC-13） |
| V1-m01 | Minor | プロトコル 6.1 に、STAT・READDIR・OPENDIR の返った値を確かめる手順が無い | 採用（検査の表は `bios.md` 6.4 の 1 か所にして、プロトコルから参照する） | プロトコル 6.1、`bios.md` 6.4 |
| V1-m02 | Minor | SC-19 の「EBUSY は先が開かれている」が、元を開くところの EBUSY に当てはまらない | 採用 | `syscall.md` 8 章 |
| V1-m03 | Minor | `cat` が最初のエラーで止まること、残ったハンドルの排他、EBUSY と EMFILE の順を、テストで見分けられない | 採用 | `syscall.md` 10 章、プロトコル 11 章、`executable-format.md` 8 章 |
| V2-M01 | Major | `lrx-builder` が、入口（`_start`）が `_CODE` の先頭でないリンクの結果を見逃す | 採用（`lrx-builder` だけの検査として足した。LRX の形式とローダーは変えない） | `executable-format.md` 6.3・8 章（EF-08） |
| V2-m01 | Minor | `abi-z80.md` 5.3 のスタックの空き（2 バイト）が、`lrx_syscall` を `CALL` する場合には足りない | 採用 | `abi-z80.md` 5.3 |
| V2-m02 | Minor | 差し替えのテストの大きさに、ヘッダの 32 バイトが入っていない | 採用 | `executable-format.md` 8 章 |
| V2-m03 | Minor | ローダーの「ハンドルが残らない」のテストに、EXE-06 の例外が入っていない | 採用 | `executable-format.md` 8 章 |

- 不採用は無い。
- 反映の中で決めた細部: `lrx-builder` が検査で失敗したときも、前の `.lrx` を消す（リンクの失敗と同じ。V2 の意見による）。引数の無い `cat` は、FD 0 を閉じない。
- この回の反映に対する再レビューは、B.9 に記録した。

### B.9 残りの 4 つの文書の再レビュー（3 回目）

- 日付: 2026-12-19。道具と設定は B.1 と同じ。指示: `docs/codex-review-prompt.md` の「Phase 0 の設計の再レビュー（残りの 4 つの文書・3 回目）」。単位 W1（BIOS・システムコール・プロトコル）と単位 W2（ABI・実行形式）で、B.8 の 11 件の反映（コミット `1c8c8f2`）を確かめ、新しい問題を探した。
- 反映の判定: W1 は担当 7 件、W2 は担当 4 件が、すべて解決。一部・未解決は無い。
- 新しい指摘: W1 は Minor 3、W2 は Minor 1。合わせて 4 件。Critical と Major は無い。
- Phase 1 に進める状態かどうか: W1・W2 とも、担当の範囲で「進める」とした（残った指摘は、テストの前提と説明の書き方で、実装の開始を止めない）。
- Codex が確かめたこと: SC-13 の状態の移り方を模型にして、6 バイトの分け方の 32 通りを数え上げた（最初の EINVAL でやめれば、どれも LED は 5）。`lrx_write_all` の宣言は、SDCC 4.6.0 でコンパイルして確かめた。入口の位置の検査は、試作の `hello.noi`・`hello.ihx` の値で、前回の反例を断ることを確かめた。新しい仕様の HostFS・BIOS・libc・7 本のコマンド・ローダー・`lrx-builder`・Makefile の実行は、していない（Phase 1 以降のテストで確かめる）。
- B.8 で選んだ点（SC-21 の `lrx_write_all`、SC-13 の変更、`lrx-builder` の入口の位置の検査と失敗のときの `.lrx` の削除、`cat`・`cp` の閉じる順）は、どれも妥当とされた。SC-21 は、スコープの拡大には当たらないとされた（要件 SYS-07 が、関数の一覧を `syscall.md` に任せている）。

| ID | 重要度 | 指摘 | 裁定 | 反映先 |
|---|---|---|---|---|
| W1-m01 | Minor | `/dev/led` の分けて書くテストと SC-13 の理由に、「最初の EINVAL で書くのをやめる」の条件が無い（続けて書くと、LED は 7 になる） | 採用 | `syscall.md` 10 章・11 章（SC-13） |
| W1-m02 | Minor | 出力のエラーの文のテストに、`ls` の出力の中身と、リダイレクト先のファイルの状態の前提が無い | 採用 | `syscall.md` 8 章・10 章 |
| W1-m03 | Minor | プロトコル 6.1 の手順 5 が、HANDLE だけを返す操作でも DATA を読むように読める | 採用 | プロトコル 6.1 |
| W2-m01 | Minor | `lrx-builder` の「入口の位置」の行の説明（`l__CODE` が 0 と、crt0 が先頭に無いこと）が正確でない | 採用 | `executable-format.md` 6.3 |

- 不採用は無い。どの反映も、説明とテストの前提を直しただけで、動きは変えていない。
- 意見として出た点: 一般のアプリが FD 2 を閉じた場合、`lrx_perror` は文を出せない（7 本のコマンドは FD 2 を閉じないので、当たらない）。実装では、`lrx_perror` の中の失敗をもう一度 `lrx_perror` で知らせない。
- この回の反映（4 件）に対する Codex の再レビューは、行っていない。

## 付録 C. 測定の記録

（要件 MSR-01。各 Phase の終わりに、OS の大きさとスタックの使用量を足す。値は、`build/size.txt` と `build/stack.txt` の実測）

### C.1 Phase 1（v0.1.0）

測った日: 2026-12-19。SDCC 4.6.0、`--opt-code-size`。Z80-Lens は `5cde5d0` の `src/core`（`cpm` モードのボード）。

| 項目 | 値 | 枠 |
|---|---:|---:|
| コードと定数 | 3,459 B | 20,480 B |
| 変数 | 302 B | 3,072 B |
| スタック（固定） | 1,024 B | 1,024 B |
| OS の大きさ（上の 3 つの合計） | 4,785 B | 目標 16,384 B、上限 24,576 B |
| 0 ページ（イメージに入る分） | 26 B | 256 B |
| スタックの使用量の最大 | 38 B | テストが失敗にする値 768 B |

モジュールごと（`obj/` の `.rel` の領域の大きさ。バイト）:

| モジュール | コードと定数 | 変数 |
|---|---:|---:|
| `arch/z80/head.s`（0 ページの 26 B を除く） | 64 | 0 |
| `arch/z80/helpers.s` | 26 | 0 |
| `boards/z80-lens/console.c` | 48 | 0 |
| `boards/z80-lens/devices.c` | 44 | 0 |
| `boards/z80-lens/hostfs.c` | 66 | 1 |
| `kernel/main.c` | 521 | 2 |
| `kernel/tty.c` | 533 | 131 |
| `kernel/error.c` | 434 | 0 |
| `kernel/klib.c` | 380 | 0 |
| `shell/shell.c` | 170 | 168 |
| `shell/parse.c` | 848 | 0 |
| `shell/builtins.c` | 325 | 0 |
| 合計 | 3,459 | 302 |

スタックの使用量（場面ごと。バイト）:

| 場面 | 使用量 |
|---|---:|
| 起動して、プロンプトを出すまで（HostFS が無い・ある・版が合わない。どれも同じ） | 38 |
| 入力を待っている | 24 |
| 行の編集（BS・DEL・TAB・127 文字を超える入力） | 37 |
| 空の行 | 35 |
| `help`、`echo`（16 個の引数、127 文字の行）、無いコマンド、リダイレクト、行の誤りの 5 つ | 37 |
| 行の入力中の Ctrl-C | 33 |
| `reboot` | 38 |
| 予期しない RST（スタックを初めから使い直す） | 22 |

- スタックがこれほど浅いのは、Phase 1 には、ファイル・FD・アプリの実行がまだ無いためである。試作（付録 A.5）の最大は 429 B で、アプリの実行中のシステムコールを含んでいた。Phase 3 で、同じ場面を測り直す。
- `reboot` と同じ場面をくり返しても、使用量は増えない（テストで確かめた）。

## 変更履歴

| 版 | 日付 | 内容 |
|---|---|---|
| 0.1 | 2026-12-18 | 要件 0.1 と Phase 0 の技術検証から作成（Codex 設計レビュー前） |
| 0.2 | 2026-12-18 | Codex 設計レビューの指摘を反映し、付録 B に記録した。大きさの検査をリンカーのマップで行う（2.3）、スタックの下限（2.4）、リダイレクトの失敗の後始末（3.2）、システムコールの検査の順（3.4）、`kernel_sp` の無効化（3.5）、Ctrl-C で受信 FIFO を空にする（3.6）、履歴の消去と HostFS のポートの直接の操作の拒否（7.1、AD-10、9 章） |
| 0.3 | 2026-12-18 | Codex 再レビューの指摘を反映し、付録 B.3 に記録した。履歴の分岐の禁止に、デバイスの `reset()` の検査、実行の禁止の印（AD-14）、再生の失敗の後の「Reset が要る」状態、公開の入口の棚卸しを足した（7.1、9 章、Z-02・Z-04・Z-09）。11 章のリスクの表を直した |
| 0.4 | 2026-12-18 | Codex 再レビュー（2 回目）の指摘を反映し、付録 B.4 に記録した。履歴の分岐の禁止を、Board が作る門（AD-14。開・過去位置・Reset が要る）にまとめ直した。立て直しの道（Reset）、内部の道の分離、`loadPackedState`・デバイスの `read`・`write`・`attach` の検査、`takeOutput` の扱い、`changeListener` の制限を足した（7.1、9 章、Z-02・Z-09）。AD-10 の条件の書き方を直した |
| 0.5 | 2026-12-18 | Codex 再レビュー（3 回目）の指摘を反映し、付録 B.5 に記録した。7.1 の門の表を、操作ごとに 3 つの状態での可否を示す形にした。検査を「普通の変更」と「立て直しの始め」に分け、変化の知らせ先の持ち主、検査の時点（引数の検証の後）、部品を作る順、`runBatch` の拒否の優先、試作の R6 の扱いを足した（7.1、9 章、Z-09）。付録 B.3・B.4 の記録を直した |
| 0.6 | 2026-12-18 | `bios.md` に合わせ、起動の HostFS への接続の順を「RESET の後に GET_VERSION」に直した（3.1） |
| 0.7 | 2026-12-18 | `abi-z80.md`・`syscall.md` に合わせた。システムコールの検査の順（3.4）、終了コードと `program_run` の戻り値（3.3・3.5）、アプリを終えるときの `^C` の表示（3.6）、`/dev` とルートをカーネルが答えること（4.2）、`--Werror` と warning 323、libc のライブラリ（5.1）。12 章から、決めた 2 つを外した |
| 0.8 | 2026-12-18 | `executable-format.md` に合わせた。`stack_size` の下限の値と初期値つきの変数（2.4）、アプリの `--data-loc 0`（5.1）。12 章を、残した項目が無いことと、決めた場所の表に直した |
| 0.9 | 2026-12-18 | 要件 REL-07 の絞り込み（要件書 0.9）に合わせ、AD-12 を「LrexOS のための画面の変更」と書き、Z80-Lens 自体の画面の改善（Stage UI）が対象でないことを足した（7.3 と、決定の一覧） |
| 0.10 | 2026-12-18 | Codex 設計レビュー（残りの 4 つの文書）の指摘を反映し、付録 B.6 に記録した。リダイレクトを開く順（3.2）、ローダーが開いた後に大きさを取り直すことと、戻り先の `main_returned`（3.3）、後始末の `close` のエラー（3.5）、`/dev` の一覧の FD の状態（4.1）、失敗したリンクが残すファイルの消し方と、認める警告（5.1）、`lrx-builder` の重なりの検査（5.2）、付録 A.2 の補助関数と残るファイルの記録を直した |
| 0.11 | 2026-12-18 | Codex 再レビュー（残りの 4 つの文書）の指摘を反映し、付録 B.7 に記録した。リダイレクトと「書き手は 1 つだけ」の決まり（3.2）、HostFS のハンドルの解放の例外（3.5、4.1）、失敗したリンクで前の `.lrx` も消すこと（5.1）を直した |
| 0.12 | 2026-12-19 | Codex 再レビュー（2 回目）の指摘を反映し、付録 B.8 に記録した。後始末の例外に CLOSEDIR を含めた（3.5、AD-06）。`lrx-builder` が検査で失敗したときに前の `.lrx` を消すことを足した（5.1）。`lrx-builder` の検査に、入口の位置を足した（5.2） |
| 0.13 | 2026-12-19 | Codex 再レビュー（3 回目）の結果を、付録 B.9 に記録した。本文は変えていない |
| 0.14 | 2026-12-19 | Phase 1 Step 1（骨組み・起動・BIOS のコンソール・tty・起動の表示）の実装で決めた細部を足した。`kernel/klib.c` と内部のヘッダ（1.3、AD-15）、`0x0008` の Phase 3 までの中身と、予期しない RST の表示の形（2.2、AD-04）、シェルの行の入力と Ctrl-D（3.2）、`VERSION` の値（3.7、AD-16）、`make link`・`make clean` と成果物の置き場所（5.1）、入力待ちの検出と試験用のデバイス、`external/z80-lens` の作り方（6.1、AD-17） |
| 0.15 | 2026-12-19 | Phase 1 Step 2（行の解析・組み込みコマンド・エラーの文）で決めた細部を足した。行の解析の決まりと、行の誤りの 5 つの文（3.2、AD-18）、Phase 1 の仮の動き（リダイレクトと外部コマンド）、`help` の形（AD-19）、`echo`、`reboot` が受信を捨てること（AD-20） |
| 0.16 | 2026-12-19 | Phase 1 Step 3（大きさの検査・`make check`・測定）で決めた細部を足した。共通の部分の検査の中身（1.2）、スタックの測り方（2.1、AD-03）、大きさの検査の読み取りの細部と終了コード（2.3）、`make check` の 3 つの検査と、置き場所を変える指定（5.1）、道具の出す文の言語（5.2、AD-21）、ビルドのテスト（6.1）。付録 C に、Phase 1 の大きさとスタックの実測を記録した |
