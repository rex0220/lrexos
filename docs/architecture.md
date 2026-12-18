# LrexOS 詳細設計書（全体構成）

版 0.1（Phase 0 Step 3、Codex 設計レビュー前）　2026-12-18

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
| | `device.c` | `/dev` のデバイス表と、各デバイスの読み書き |
| | `fd.c` | FD の表、`k_open` などのファイルの API |
| | `program.c` | LRX の検査と読み込み、引数の配置、実行、後始末 |
| | `syscall.c` | システムコールの振り分け、ポインタの検査、Break の確認 |
| | `error.c` | エラーの英語の文（`include/lrexos/errtext.h` を libc と共有） |
| `fs/` | `path.c` | パスの解決と正規化（カレントディレクトリ・`.`・`..`・長さ） |
| | `fs.c` | バックエンド（`bios_fs_*`）の呼び出しの薄い包み、`/dev` との振り分け |
| `shell/` | `parse.c` | コマンド行の分割、引用符、リダイレクトの記号 |
| | `shell.c` | 入力の繰り返し、コマンドの探し方、リダイレクトの付け外し |
| | `builtins.c` | `help`・`cd`・`pwd`・`echo`・`reboot` |
| `include/lrexos/` | 共通のヘッダ | エラー番号、システムコールの番号と引数のブロック、LRX のヘッダ、`stat` と `readdir` の構造体、BIOS の API、版 |
| `libc/` | 最小 libc | `crt0`（`libc/arch/z80/`）、システムコールの包み、`string.h`・`stdio.h` の一部、エラーの文 |
| `commands/` | 外部コマンド | `ls`・`cat`・`cp`・`rm`・`mkdir`・`uname` |
| `apps/hello/` | `hello` | あいさつと引数の表示、アプリのひな形 |
| `rootfs/` | 初期 FS のもと | `/home/readme.txt` など（`/bin` はビルドで入れる） |
| `tools/` | 道具 | LRX の生成、FS イメージの生成、大きさの検査、マニフェストの生成 |
| `tests/host/` | ホストの C テスト | 共通の部分をホストの C コンパイラでテストする |
| `tests/z80/` | Z80 の実行テスト | Z80-Lens の core で OS とアプリを動かす（Vitest） |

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

### 2.2 0 ページ

| 番地 | 中身 |
|---|---|
| `0x0000` | `jp boot`（起動。`reboot` と、`RST 00h` もここへ来る） |
| `0x0008` | `jp syscall_entry`（RST 08h。ABI v1 で保証） |
| `0x0010`–`0x0030` | 予約（`jp unexpected_rst`） |
| `0x0038` | `jp unexpected_rst`（`0xFF` を実行したときなど） |
| `0x0066` | `retn`（NMI。使わない） |
| その他 | 予約 |

- **AD-04** 予期しない RST（`0x10`〜`0x38`）は、`unexpected rst at <番地>` を表示して HALT する。割り込みが無効なので CPU は止まり、Reset で戻る（要件 BOOT-05）。壊れた状態で動き続けるより、止まった場所を観察できるほうを選ぶ。
- 0 ページは OS のイメージ（Intel HEX）に含める。Reset ではイメージごと置き直すので、アプリが壊しても戻る。

### 2.3 OS の大きさの検査

（要件 MEM-02、BLD-05）

`tools/check-size.ts` が、リンカーの出した記号の一覧（`.noi`）から次を検査する。

| 検査 | 失敗の条件 | 警告の条件 |
|---|---|---|
| コードと定数の終わり | `0xF000` を超える | — |
| 変数の終わり | `0xFC00` を超える | — |
| OS の大きさ（コード＋定数＋変数＋スタック 1 KiB。0 ページは除く） | 24 KiB を超える | 16 KiB を超える |

- 結果を `build/size.txt` に書き、CI の記録に残す（要件 MSR-01）。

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
- OS は、`load + image_size + bss_size + stack_size ≤ 0x9F00` を検査する（試作と同じ）。
- 動的なメモリ確保（`malloc`）は v1.0 では提供しない（要件 MEM-04）。

## 3. 動作の流れ

### 3.1 起動

```text
Z80-Lens: OS のイメージ（0 ページ＋0xA000〜）を RAM に置き、PC=0x0000 で動かす
0x0000  jp boot
boot:   DI → SP=0x0000（最初の push は 0xFFFE）→ 変数の領域を 0 で埋める → 初期値を写す → call kmain
kmain:  bios_init（UART の Break を消す）
        → bios_fs_connect（GET_VERSION で HostFS を確かめ、RESET で全ハンドルを閉じる）
        → tty・FD の初期化（FD 0〜2 = /dev/tty）、カレントディレクトリ = /
        → 起動の表示（3.7）→ shell_run（戻らない）
```

- 起動のたびに HostFS へ RESET を送る。Z80-Lens の Reset（ハンドルを消す）でも `reboot`（Z80-Lens はハンドルを持ったまま）でも、ゲストとホストのハンドルがそろう。（要件 BOOT-04、BOOT-05）
- HostFS が無いときは、ポートの読み出しが `0xFF` になる（Z80-Lens の PortIOBus の決まり）。プロトコルは STATUS に `0xFF` を使わないことにし、これで「HostFS が無い」と分かるようにする（`hostfs-protocol.md` で決める）。このときもシェルを起動し、ファイルの操作は EIO を返す。（要件 BOOT-02、AD-05）
- `reboot` は `0x0000` へ飛ぶ。変数を 0 で埋め直すので、FD の表・カレントディレクトリ・tty の状態はすべて初期化される。コードは置き直さない（RAM のコードが壊れていたら、Z80-Lens の Reset で戻す）。

### 3.2 シェルの 1 行

```text
shell_run:
  プロンプト → tty_read_line（行の入力。Ctrl-C なら捨ててやり直し）
  → parse_line（引数・引用符・リダイレクト。誤りなら表示して次の行へ）
  → redirect_apply（FD 0・1 を控えてから、開いたファイルに差し替える。開けなければ表示して次の行へ）
  → 組み込みコマンド / program_run（外部コマンド）
  → command_cleanup（3.5）
```

- コマンドの探し方は要件 SH-04 のとおり。外部コマンドのパスは `fs/path.c` で正規化してから `program_run` に渡す。

### 3.3 外部プログラムの実行

```text
program_run(path, argc, argv):
  k_stat → 通常のファイルか、大きさは
  k_open（FD を 1 つ一時的に使う）→ ヘッダ 32 B を読む → 検査（要件 EXE-03）
  → イメージを 0x0100 へ 256 B ずつ直接読む → 足りなければ ENOEXEC
  → k_close → BSS を 0 で埋める → 引数を 0x9F00〜へ置く
  → program_start(info)       ……アプリが動く……
  ← 終了コード（exit・main の戻り・Ctrl-C）
```

- `program_start`（`arch/z80/syscall.s`）は、IX を積んでから、その時の SP を `kernel_sp` に覚え、SP をアプリの初めの SP にして、戻り先に `exit` を呼ぶ小さな入口を積んで、HL=`argc`・DE=`argv` で入口へ飛ぶ。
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
  Break が来ていれば → 後に残った 0x03 を捨てる → program_exit(-EINTR)
  番号で振り分け（定義の無い番号は ENOSYS）
  ブロック・ポインタ・長さ・文字列がアプリの領域にあるか検査（無ければ EFAULT）
  k_* を呼ぶ → 戻り値（負はエラー）
```

- アプリのスタックの消費は、`call` と `rst` の戻り先の 4 B だけ。
- 引数のブロックそのものもアプリの領域にあることを検査する。
- アプリが動いていないとき（`kernel_sp` が 0）の RST 08h は、何もせずに ENOSYS を返す。

### 3.5 プログラムの終わりと後始末

- `program_exit(status)` は、SP を `kernel_sp` に戻し、IX を戻して、`program_start` から `status` を返す。アプリの領域の中身はそのまま残る（観察できる）。
- **AD-06** 後始末は、組み込みコマンドの後にも外部コマンドの後にも、同じ `command_cleanup` で行う。（要件 EXE-06、SH-03）
  1. FD 3〜7 で開いているものを、すべて閉じる（HostFS のハンドルも閉じる）。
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

- Break のフラグは UART の状態のビットで見て、制御のビットで消す（`bios_console_break` / `bios_console_clear_break`）。受信 FIFO に入った `0x03` は、扱ったときに読み捨てる。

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
- 版の文字列は `VERSION` ファイルから Makefile が作る（`include/lrexos/version.h`）。`uname` も同じ文字列を使う（`LrexOS 1.0.0 z80`）。
- 名前（`Z80-Lens`・`Z80`・`64 KiB`）はボードと CPU の部分が持ち、共通の部分には書かない。
- 計画 24 の「Booting kernel... OK」などの行は、実際の段階と結び付かないので出さない（AD-07）。

## 4. FD・HostFS のハンドル・エラー

### 4.1 FD の表

（要件 SYS-05。計画 27 の 6）

| 項目 | 中身 |
|---|---|
| 種類 | 空き・tty・デバイス・ファイル・ディレクトリ |
| 向き | 読む・書く（open のモードから） |
| HostFS のハンドル | ファイル・ディレクトリのとき、HostFS が返したハンドル（0〜15） |
| デバイス | デバイス表の番号 |
| デバイスの状態 | `/dev/led` の書きかけの数字、`/dev/dip` の読み終わり など |

- FD は 8 個（0〜7）。新しい FD には、空いている最小の番号を使う。
- FD と HostFS のハンドルは 1 対 1 とし、共有しない（`dup` は無い）。ゲストが同時に使う HostFS のハンドルは最大 8 個で、HostFS の上限 16 個に届かない。
- `/dev` のデバイスと tty は HostFS のハンドルを使わない。
- 読み書きの位置は HostFS のハンドルが持ち、ゲストは持たない（`lseek` が無いため）。

### 4.2 ファイルの API の振り分け

```text
k_open(path) → path_resolve（カレントディレクトリから正規化）
             → /dev/<名前> ならデバイス表（HostFS の中身を見ない。要件 DEV-01）
             → それ以外は bios_fs_open（HostFS）
```

- `/dev` そのものの `opendir` は、デバイス表から一覧を作る（HostFS の `/dev` は空のディレクトリ。`ls /` に `dev` が出るように初期 FS に置く）。
- `/dev` の中の作成・削除は、HostFS に送らずに拒否する。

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
| `make apps` | `build/bin/*.lrx`（外部コマンド 6 本と `hello`） |
| `make rootfs` | `build/rootfs.json`（初期 FS。`rootfs/` ＋ `build/bin/`） |
| `make dist` | `build/dist/`（OS のイメージ・記号の一覧・初期 FS・マニフェスト） |
| `make test-host` | `tests/host/` をホストの C コンパイラで組み立てて実行 |
| `make check` | 大きさの検査、共通の部分の検査（AD-01）、警告の検査 |

- SDCC: OS は `-mz80 --opt-code-size --nostdlib --no-std-crt0 --code-loc 0xA000 --data-loc 0xF000`、アプリは `--code-loc 0x0100 --data-loc 0`。
- `.DELETE_ON_ERROR:` を置き、リンクの失敗で途中の成果物を残さない（要件 BLD-03、付録 A.2）。
- SDCC の版を `sdcc --version` で確かめ、4.6.0 でなければ止める（要件 BLD-01）。
- 警告は出力を集めて、`abi-z80.md` に理由とともに列挙した警告（例: `main(int argc, char **argv)` の warning 323）以外があれば失敗にする（要件 BLD-04）。

### 5.2 道具

- **AD-11** `tools/` は TypeScript で書き、Node 24 の型の取り除き（`node tools/x.ts`）でそのまま動かす。外部の npm の部品は使わない。
  - 理由: JSON と base64 を扱う FS イメージは、C より短く正確に書ける。Node はテスト（Vitest）のためにすでに必要。
  - 制約: Node がそのまま動かせる書き方（`enum`・`namespace` などを使わない）に限る。

| 道具 | 入力 → 出力 |
|---|---|
| `lrx-builder.ts` | SDCC の `.ihx`・`.noi` → `.lrx`（イメージの連続・範囲・入口を検査） |
| `fs-image.ts` | `rootfs/` と `build/bin/` → `rootfs.json`（パスの順・base64・要件 FS-02 と FS-05 の検査） |
| `check-size.ts` | `.noi` → 大きさの検査（2.3） |
| `manifest.ts` | `build/dist/` → `manifest.json`（版・コミットの SHA・各ファイルの SHA-256・SDCC の版） |

- FS イメージの検査の規則は、Z80-Lens の Import の検査（`src/hostfs/image.ts`）と同じでなければならない。Phase 5a で、両方に同じ正しい例と誤りの例を通すテストを置く。

## 6. テスト

### 6.1 lrexos のテスト

| 種類 | 場所 | 中身 |
|---|---|---|
| ホストの C | `tests/host/` | パスの正規化・行の解析・FD の表・デバイスの値の解釈・LRX の検査・エラーの文。BIOS はテスト用の実装（文字列のコンソール、メモリ上の小さな FS）に差し替える |
| Z80 の実行 | `tests/z80/` | Z80-Lens の core で OS を起動し、UART で打って出力を確かめる。ABI・システムコール・コマンド・リダイレクト・資源の解放・スタックの使用量 |
| 道具 | `tests/tools/` | LRX と FS イメージの生成、大きさの検査 |

- Z80 の実行テストの土台は、試作の `Machine`（付録 A.5）を発展させた `LrexMachine` とする。
  - 入力待ちは、入力を読む BIOS の関数の入口にブレークポイントを置き、受信 FIFO が空なら「待っている」と判断する（1 区切りの単位ではなく、命令の単位で止まる）。
  - Phase 1 は Z80-Lens の `cpm` モードのボードを使う。Phase 2 からは `lrexos` モードのボードを使い、HostFS は Z80-Lens の本物（core のデバイスと `src/hostfs/`）を使う。
- lrexos のテストは、Z80-Lens の `src/core`・`src/loader`・`src/hostfs` を `@z80-lens/*` で import する（要件 REL-03。試作の `vitest.config.ts` と `tsconfig.json` の形）。

### 6.2 CI

- **lrexos**（GitHub Actions）
  1. SDCC 4.6.0 を公式の Linux 版の配布物から入れる。SHA-256 を `tools/sdcc.sha256` で確かめ、キャッシュする。
  2. `make`、`make check`、`make test-host`
  3. `z80-lens.ref` の SHA で Z80-Lens を取り出し、`npm ci`、型検査、Vitest
- **Z80-Lens**: 取り込んだ `os/lrexos/` の成果物で、起動と基本の操作の結合テストを行う。SDCC は使わない（要件 TST-03）。

## 7. Z80-Lens との統合

### 7.1 履歴の分岐の禁止（方式 B）

（要件 HIS-02、HIS-03。付録 A.4 の比較で採用。差分は Phase 1 で試作とともに消えるため、要点をここに残す）

| 部分 | 変更 |
|---|---|
| `History` | `branchPolicy: 'truncate' \| 'forbid'`（既定は `'truncate'`）。`assertMayChangeBoard(operation)` は、`'forbid'` かつ過去位置なら `PastPositionError` を投げる |
| `Device` | `hostInputGuard: (() => void) \| undefined`。History が、自分の対象のデバイスに検査の関数を入れる |
| 入力の入口 | `Uart.receive`・`Uart.sendBreak`・`DipSwitch.setValue`・`DipSwitch.toggle`・`KeyInput.setValue`・`KeyInput.setKey`・`DiskController.setMedium` は、**状態を変える前に** `hostInputGuard` を呼ぶ |
| 最後の守り | `handleDeviceChange` で、`'forbid'` の過去位置に変化が届いたら、変化を `undo()` して内部の誤りとして投げる（検査を呼び忘れたデバイスを見つけるため） |
| Board | `reset`・`loadProgram` と `History.setRecording` は、先に `assertMayChangeBoard` を呼ぶ |
| 方針の決め方 | 試作は `BoardOptions.historyBranchPolicy` で渡したが、本番は **モードから決める**（`'lrexos'` なら `'forbid'`、ほかは `'truncate'`）。外から変えられないようにする |

- 試作の結果: Z80-Lens の全テスト 9,702 件が通り、型検査と lint も通った。変更は `src` の 10 ファイル・約 81 行。
- **AD-10** HostFS は History の対象のデバイスに **入れない**（要件 HFS-06）。試作の R7 は、検査の働きを見るため HostFS の形のものを History に渡したが、本番では Board が HostFS のホスト側の変更の入口（アップロード・Import・初期化）に、次の 3 つを確かめる関数を渡す。
  1. `history.assertMayChangeBoard`
  2. CPU が止まっていること
  3. 対象のファイルが開かれていないこと（アップロードのとき）

  どれかに当たれば、状態を変える前に拒否する（要件 HIS-05）。

### 7.2 Z80-Lens への要求（Stage 4 の下書き）

（要件 REL-06。Phase 2 の着手時に、Z80-Lens の `docs/requirements.md` の Stage 4 の節と `docs/architecture.md` へ移す）

| ID | 要求 | Phase |
|---|---|---|
| Z-01 | `BoardMode` に `'lrexos'` を足す。全域 RAM、UART・LED・DIP・7 セグメント・HostFS（`0x40`–`0x4F`）をつなぎ、ディスクとキー入力はつながない。履歴の方針は `'forbid'`（7.1） | 2 |
| Z-02 | 履歴の分岐の禁止（7.1 の方式 B）。Standard・CP/M は今の動きのまま | 2 |
| Z-03 | HostFS のデバイス（`src/core/devices/host-fs-device.ts`）: ポートとレジスタ、コマンドの振り分け、エラーの状態。ファイルの中身は、core に定義する同期のサービスの型（`HostFsService`）を通して扱う。`DeviceChange` を出さず、History の対象に入れない。Board の Reset でハンドルとレジスタを初期化する | 2 |
| Z-04 | `src/hostfs/`（純粋 TS。core の公開の型だけを import）: ファイルの木・上限・パスの検証・ハンドル・`HostFsService` の実装・FS イメージ（JSON）の読み書きと検査。層の境界のテストに加える | 2 |
| Z-05 | ビルド済みの LrexOS の取り込み: `os/lrexos/`（成果物とマニフェストだけ。ソースは置かない）、取り込みの道具（マニフェストのハッシュを確かめる）、`src/roms/lrexos/`（`?raw` で読み、CP/M と同じく遅延ロード） | 5a |
| Z-06 | 画面: モードの名指し（S3c-10 の一覧: `url-mode`・`ModeToggle`・`ModeShell`・Workbench の作り方）、lrexos モードの Reset（OS を置き直し、HostFS を初期化）、ターミナルの Ctrl+D（lrexos モードだけ）、ファイルの画面、変更の表示と確認、過去位置の注意、日英の文言 | 5a |
| Z-07 | 解説の層（`src/explain/state.ts`）: lrexos モードの番地の領域（0 ページ・アプリ・OS）とポート（HostFS）。システムコールの解説は必須としない | 5a |
| Z-08 | MCP は Standard モードだけのまま変えない | — |
| Z-09 | テスト: HostFS の単体、プロトコル、方式 B の要求（R1〜R12）、モード、画面、Import の検査、Standard・CP/M の回帰、4 MHz の性能、`check:dist` | 2〜5a |
| Z-10 | lrexos モードの履歴の容量の見直し（既定 10,000 命令。256 B の転送 1 回で 256 命令分を使う） | 5a |

### 7.3 Z80-Lens の開発の進め方と版

- **AD-12** Z80-Lens は main への push で公開サイトに出る。要件 REL-07 を守るため、次のように分ける。
  - Phase 2〜4: core と `src/hostfs/` の変更（Z-01〜Z-04）は main に入れてよい。lrexos モードは URL からも画面からも選べないので、利用者には見えない。Standard・CP/M の回帰テストで変わらないことを確かめる。
  - Phase 5a: 画面の変更（Z-05〜Z-07）は main とは別のブランチで進め、Phase 5a の完了条件を満たしてから main に入れる。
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
| UART・DIP などの入力 | 拒否（状態を変える前） | 許可 | デバイスの入口（`hostInputGuard`）＋ UI・MCP の入口 |
| Reset・プログラムの読み込み・記録の切り替え | 拒否（UI は先に最新位置へ戻す） | 許可 | Board・History ＋ UI |
| HostFS の閲覧・ダウンロード・Export | 許可（最新の状態） | 許可（ダウンロードと Export は CPU の停止中） | ファイルの画面 |
| HostFS へのアップロード | 拒否 | CPU の停止中、対象が開かれていないとき | Board が渡す検査（AD-10） |
| Import・初期化 | 拒否 | CPU の停止中。OS を再起動し、履歴を消す | Board が渡す検査 |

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
| ホストとゲストのずれ | 起動のたびに RESET を送る。ホスト側の変更は最新位置・停止中・開かれていないときだけ |
| HostFS と履歴のずれ | 方式 B で分岐を止める。再生で I/O が出ないことをテストで保証する |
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

- SDCC の初期値つきの変数（`_INITIALIZER`・`_INITIALIZED`）を持つアプリで、イメージと BSS の境界をどう取るか（試作の `hello` には初期値つきの変数が無かった）。`executable-format.md` で決め、Phase 3 のテストで確かめる。
- 乗除算の補助関数（`__mulint` など）を OS で使うか。試作の OS は使わずに書けた。libc とアプリのために `libc/arch/z80/` に置くかを `abi-z80.md` で決める。

## 13. 設計の判断の一覧

| ID | 判断 | 理由 |
|---|---|---|
| AD-01 | 共通の部分は `-Iinclude` だけでコンパイルし、SDCC の拡張が無いことを CI で検査する | 移植性（要件 BSP-05）を、人の注意ではなく機械で守る |
| AD-02 | OS の領域を固定の境界で 3 つに分ける（コード 20 KiB・変数 3 KiB・スタック 1 KiB） | 番地が版の中で動かず、観察しやすい。実測に対して余裕がある |
| AD-03 | OS のスタックは 1 KiB。テストで 75% を超えたら失敗 | 実測 429 B の 2 倍以上の余裕と、早めの警告 |
| AD-04 | 予期しない RST は表示して HALT | 壊れた状態で動き続けず、止まった場所を観察できる |
| AD-05 | STATUS の `0xFF` を「HostFS が無い」に使う | 未接続のポートは `0xFF` を返すので、追加の仕組みが要らない |
| AD-06 | 後始末は、すべてのコマンドの後に同じ手順で行う | リダイレクトとアプリの FD を、場合分けなしで漏らさず閉じる |
| AD-07 | 起動の表示から「Booting kernel... OK」などの行を除く | 実際の段階と結び付かない表示を出さない |
| AD-08 | エラーの文を 1 か所に書き、カーネルと libc で共有する | 表示を統一し（要件 ERR-03）、ずれをテストで防ぐ |
| AD-09 | HostFS のエラーのコードを LrexOS のエラー番号と同じ値にすることを推奨する | BIOS の変換が単純になり、観察しやすい |
| AD-10 | HostFS を History の対象に入れず、ホスト側の変更の入口に Board が検査を渡す | 要件 HFS-06 と、方式 B の「状態を変える前に拒否」を両立する |
| AD-11 | 道具は TypeScript で書き、Node 24 でそのまま動かす | JSON と base64 を短く正確に扱える。依存を増やさない |
| AD-12 | Z80-Lens の画面の変更は、Phase 5a まで別のブランチで進める | main は公開サイトに直結しているため（要件 REL-07） |
| AD-13 | Z80-Lens v2.0.0 を Phase 5a（LrexOS v0.5.0）で出し、v2.1.0 で LrexOS v1.0.0 を取り込む | Phase 5a の完了条件が「一般の利用者が使える」ため |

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

- 補助関数が足りないと link は exit 1 で失敗するが、`.ihx` が残る。Makefile に `.DELETE_ON_ERROR:` が要る。
- 補助関数は SDCC の（GPL の）ソースを写さず、約束（レジスタの受け渡し）だけを確かめて自前で書いた。
  - `___sdcc_enter_ix`: `pop hl / push ix / ld ix,#0 / add ix,sp / jp (hl)`（HL を壊す）
  - `___sdcc_call_iy`: `jp (iy)`
  - `___memcpy`: HL=先、DE=元、長さはスタック（呼ばれた側が取り除く）、DE=先を返す
- 試作の OS は、乗除算を使わずに書けた（10 進の変換は引き算）。要ったのは `___sdcc_call_iy` と `___memcpy` だけ。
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

## 変更履歴

| 版 | 日付 | 内容 |
|---|---|---|
| 0.1 | 2026-12-18 | 要件 0.1 と Phase 0 の技術検証から作成（Codex 設計レビュー前） |
