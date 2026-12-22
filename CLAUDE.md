# CLAUDE.md — LrexOS の作業の決まり

AI（Claude Code など）と開発者が、このリポジトリで作業するときの決まり。短く保ち、細部は `docs/` の各文書に任せる。

## プロジェクト

LrexOS は、小型で、移植性があり、内部の動きを観察できる Unix ライクな OS（MIT ライセンス）。C を主とし、CPU に固有の部分だけをアセンブラで書く。最初のプラットフォームは、ブラウザーで動く Z80 のシミュレーター Z80-Lens（別のリポジトリ `rex0220/z80-lens`）。

- **今の段階: Phase 6（v1.0.0）の Step 4**（2026-12-22 に着手。Phase 1〜5a は、タグ `v0.1.0`〜`v0.5.0`）。機能は足さず、見つけた誤りだけを直す。進め方は `docs/architecture.md` の AD-37: ①要件 TST-02 とテストの対応表と、足りないテスト → ②変異テストと異常系 → ③測定 → ④開発ガイド → ⑤Codex の最終レビュー → ⑥v1.0.0 の版と文書、Z80-Lens への試しの取り込み → ⑦公開と、Z80-Lens v2.2.0 での取り込み。今までの Phase の経過は、`docs/architecture.md` の 10 章・付録 B・変更履歴にある。段階が進んだら、この行を直す（短く保つ）。
- 段階と完了条件は `docs/requirements.md` の 20 章。

## 文書の地図

| 文書 | 決めること | ID |
|---|---|---|
| `docs/requirements.md` | **要件の正本**。v1.0.0 のスコープ（2 章） | `SH-03` など |
| `docs/architecture.md` | 全体の設計、メモリの配置、流れ、Z80-Lens への要求、Phase 0 の検証とレビューの記録（付録 A・B）、各 Phase の大きさとスタックと、性能の実測（付録 C）、要件 TST-02 とテストの対応表（付録 D）、変異テストの記録（付録 E） | `AD-`・`Z-` |
| `docs/hostfs-protocol.md` | HostFS のポートとコマンド、FS イメージ（JSON） | `HP-` |
| `docs/bios.md` | BIOS の API | `BD-` |
| `docs/abi-z80.md` | Z80 の ABI v1、SDCC の補助関数、警告 | `AB-` |
| `docs/syscall.md` | システムコール、エラー番号、デバイスファイル、libc | `SC-` |
| `docs/executable-format.md` | 実行形式 LRX、ローダーの検査 | `EF-` |
| `docs/codex-review-prompt.md` | Codex に独立したレビューを頼む文 | — |
| `docs/manual.md` | 操作マニュアル（利用者向け。正本ではない。`console` の例は `tests/z80/manual.test.ts` が確かめる。食い違ったらマニュアルを直す） | — |
| `docs/app-guide.md`・`docs/os-guide.md` | 開発ガイド（アプリの作り方、OS の読み方と変え方。正本ではない。例と、参照するファイル・名前は `tests/z80/guide.test.ts` が確かめる。食い違ったらガイドを直す） | — |
| `docs/gemini-handoff-*.md` | Gemini への報告と、決めてほしいこと（Phase の区切りごと） | — |
| `docs/LrexOS-development-plan-v0.4.md` | 計画書（ベースライン。書き換えない） | — |
| `docs/qiita-lrexos-spec.md` | Qiita 向けの仕様の紹介記事（正本ではない。食い違ったら記事を直す） | — |

- 食い違ったときは、要件 → 各設計書 → 計画書の順に優先する。食い違いを見つけたら、黙って片方に合わせず、直して報告する。

## 守ること

### スコープ

- v1.0.0 のスコープは `docs/requirements.md` の 2 章で固定している。**独断で広げない。減らさない。**
- 変えるときは、オーナー（rex0220）の判断を得て、要件の変更履歴に記録してから行う。
- 要件に無い細部を決めたときは、決めた文書に判断の ID を付けて理由を書き、オーナーに「選んだ点」として伝える。

### 設計と文書

- 動きを変えるときは、**先に文書を直す**。コードだけを先に変えない。
- 文書を直したら、版と変更履歴を更新し、関連する文書を合わせる。要件の ID と判断の ID の参照が切れていないかを確かめる。
- 1 つの操作が複数の誤りに当たるときに返すエラーは、各設計書の表の順で決まっている（要件 ERR-05）。実装とテストは、その順に従う。
- 確かめた事実と、見込みを分けて書く。SDCC の出力や Z80-Lens の動きは、実際に確かめてから「実測」と書く。

### コード

- 共通の部分（`kernel/`・`fs/`・`shell/`・`include/`）は、`include/lrexos/bios.h` と自分たちのヘッダだけを使う。ポートの番号、SDCC の拡張（`__sfr`・`__at`・`__naked`・`__asm`）、CPU に固有の命令を持ち込まない。固定幅の整数型を使う。ホストの C コンパイラ（C99、警告は誤り）でも通ること。
- SDCC 4.6.0、`--nostdlib`、`--Werror`。SDCC に付属するライブラリをリンクしない。補助関数は、SDCC のソース（GPL）を写さずに自前で書く。
- SDCC 4.6.0 が誤ったコードを出す形（数えるだけの変数を、定数でない値から定数まで数える `for`。`docs/abi-z80.md` AB-09）を書かない。`make check`（`check-loops`）が、この形を広めに探す。
- 認める警告は `docs/abi-z80.md` の 8.2 の表だけ。増やすときは、先に表に理由を書く。
- 動的なメモリ確保を使わない。OS の大きさ（目標 16 KiB、上限 24 KiB）とスタックは、CI で検査する。上限を黙って上げない。
- テストには、確かめる要件の ID を書く。境界の値と、複数の誤りに当たる場合を含める。
- 計画書やこの文書に無い依存（npm の部品、外部の道具）を足すときは、先にオーナーに確かめる。

### Z80-Lens

- Z80-Lens は別のリポジトリで、公開サイトに直結している。**Phase 0 と Phase 1 では変更しない。** Phase 2 から、Stage 4 として変更する（`docs/architecture.md` の 7 章）。
- Z80-Lens の Stage 4b の受け入れ（公開の前に確かめる完了条件）が済むまで、LrexOS のための変更で、Z80-Lens の利用者に見える動きを変えない（要件 REL-07）。Standard・CP/M モードの動きは、どの Phase でも変えない。
- lrexos のテストが使う Z80-Lens の版は、`z80-lens.ref` のコミットの SHA で固定する。

### 言語

- 設計文書・コードのコメント・コミットのメッセージは日本語。README は日本語と英語。
- OS が画面に出す文は英語（ASCII）。
- 文書は、短い文と表で書く。用語は `docs/requirements.md` の 0.4 にそろえる。

### Git と公開

- コミットと push は、オーナーが頼んだときだけ行う。
- 版のタグ（`v0.N.0`）は、GitHub の CI が通ってから付ける。Phase を閉じるときは、状態の行を直してコミットし、push を頼まれたら、先にコミットだけを push する。CI が通ったら、タグを付けて push する（同じ頼みのうちに行う）。手元のホストのテストは clang だけで動かすので、GCC にしか出ない警告は CI で初めて分かる。push したタグを付け直さずに済むように、この順にする（2026-12-21 のオーナーの判断。Phase 3 では、タグの後に CI が落ち、タグを付け直した）。
- リポジトリは、GitHub（`rex0220/lrexos`）で公開（public）している（2026-12-19 に非公開で置き、2026-12-22 に、オーナーの判断で公開した。要件 REL-02）。push したものは、すぐに誰でも読める。
- 秘密の値と個人の情報を、リポジトリにも外部のサービスにも出さない。

### 報告とレビュー

- テストやビルドの結果は、そのまま報告する。失敗は失敗として、出力とともに伝える。実行していない確認を「確かめた」と書かない。
- 設計とコードは、Codex に独立したレビューを頼む（`docs/codex-review-prompt.md`）。指摘への裁定は、`docs/architecture.md` の付録 B に記録する。

## 役割

（計画書 21 章の案による）

| 担当 | 役割 |
|---|---|
| オーナー（rex0220） | 要件・方針・最終判断 |
| Claude Code | 実装・テスト・文書化 |
| Codex | 独立したレビュー |
| Gemini・ChatGPT | 設計の検討と評価（オーナーが必要に応じて使う） |

## コマンド

| コマンド | すること |
|---|---|
| `make` | OS とアプリと初期 FS をビルドする（`build/lrexos.ihx`・`.noi`・`.map`・`size.txt`、`build/bin/*.lrx`、`build/rootfs.json`）。SDCC 4.6.0（`sdar` を含む）と Node 24 が要る。配置と大きさが決まりに外れると失敗する |
| `make test-apps` | 確認用のアプリ（`tests/z80/apps/`）を `build/test-apps/*.lrx` に作る。`all` には含めない |
| `make check` | 大きさと配置、共通の部分と libc の C（SDCC の拡張と include）、警告の設定、SDCC が誤ったコードを出す `for` の形（AB-09）を検査する |
| `make test-host` | ホストの C のテスト（共通の部分と libc の C を、テスト用の BIOS と `lrx_syscall` で確かめる。SDCC は要らない） |
| `make test-host-san` | 同じテストを、メモリの誤りなどを見つける検査（ASan・UBSan）を付けて動かす（SDCC は要らない） |
| `make dist` | 配布物（`build/dist/`。OS のイメージ・記号の一覧・初期 FS・`LICENSE`・`manifest.json`）を、HEAD のツリーから一時のディレクトリで作り直す（`docs/architecture.md` AD-35）。コミットしてから、単独で動かす。コミットしていない変更があれば失敗する |
| `npm install`（初めの 1 回） | テストの道具（Vitest・TypeScript）を入れる |
| `npm test` | Z80 の実行テストと、道具・ビルドのテスト。先に `make all test-apps link` を行う（`link` は `external/z80-lens` を作る。既定は隣の `../z80-lens`）。スタックの実測を `build/stack.txt` に、時間の実測（T ステート）を `build/time.txt` に書く |
| `npm run typecheck` | テストと道具の型検査 |
| `make clean` | `obj/`・`build/` と、作ったヘッダを消す |

- 中身は `docs/architecture.md` の 5〜6 章。CI（`.github/workflows/ci.yml`）も、同じコマンドを同じ順で動かす。
- Phase 0 の試作（`prototypes/phase0/`）は消した。要るときは、git の履歴から読む（`git show 3b587df:prototypes/phase0/README.md`）。
