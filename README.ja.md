# LrexOS

**A small, portable and observable operating system.**

小型で、移植性があり、内部動作を観察できる Unix ライクなオペレーティングシステムです。
C 言語を主体とし、CPU 固有の部分だけをアセンブラで書きます。
最初の動作プラットフォームは、ブラウザーで動く Z80 シミュレーター [Z80-Lens](https://github.com/rex0220/z80-lens) です。
Linux や POSIX との互換ではなく、OS 全体を読んで、動かして、変えて、観察できる規模を目指します。

> **現在の状況: v1.0.0。** 要件で決めた機能がそろった、はじめの正式な版です。
> Z80-Lens の core の上（lrexos モードと HostFS）で起動し、起動の表示を出して、常駐シェルで `help`・`cd`・`pwd`・`echo`・`reboot` が動きます。
> カーネルは、パスの解決、FD の表、`/dev`、HostFS のファイルの読み書きを持ちます。
> OS と別にビルドした C のプログラム（LRX。小さな libc とリンクする）が、システムコールで動きます。初期 FS の `/bin` に外部コマンドの `hello`・`ls`・`cat`・`cp`・`rm`・`mkdir`・`uname`・`grep`・`wc`・`head`・`hexdump` があり、シェルは `/bin` からコマンドを探します。
> `/bin` には、使って試し、ソースを読むための小さなサンプルアプリも 4 本あります: `led`（LED で数を数える）・`guess`（思い浮かべた数を 8 回の質問で当てる）・`memo`（メモをファイルに残す）・`primes`（素数を出す）。ソースは [apps/](apps/) にあります。
> シェルは、リダイレクト（`<`・`>`・`>>`）とパイプ（一時ファイルを使い、段を順に実行する）を扱います。`/dev/led` に書くと LED が点き、`/dev/dip` を読むと DIP スイッチの値が分かります。エラーの表示の形は、そろえています。
> 使い方は [docs/manual.md](docs/manual.md)（操作マニュアル）にあります。アプリを作るときは [docs/app-guide.md](docs/app-guide.md)、OS の中を読む・変えるときは [docs/os-guide.md](docs/os-guide.md) が入口です。
> **ブラウザーで試せます:** <https://rex0220.github.io/z80-lens/?mode=lrexos>（Z80-Lens の LrexOS モード。v1.0.0 が動くのは Z80-Lens v2.2.0 からで、それより前の版では v0.5.0 が動きます）。**Run** を押して、ターミナルで `help` と打ってください。シェルを動かし、OS の中を見て、ファイルを Export・Import できます。
> 仕様は [docs/](docs/) にあります。入口は [docs/requirements.md](docs/requirements.md)（要件）と [docs/architecture.md](docs/architecture.md)（全体の設計）です。
> ベースラインの開発計画は [docs/LrexOS-development-plan-v0.4.md](docs/LrexOS-development-plan-v0.4.md) です。

English: [README.md](README.md)

## ビルドとテスト

[SDCC](https://sdcc.sourceforge.net/) 4.6.0（この版に固定。`sdar` を含む）、Node.js 24、C99 のコンパイラ（`cc`）、GNU Make が要ります。
[Z80-Lens](https://github.com/rex0220/z80-lens) を、このリポジトリの隣（`../z80-lens`）に取り出しておきます（版は [z80-lens.ref](z80-lens.ref) のコミット）。

```sh
make             # OS のイメージ（build/lrexos.ihx・.noi・.map・size.txt）、コマンドとサンプル（build/bin/*.lrx）、
                 # 初期 FS（build/rootfs.json）を作る
make check       # 配置と大きさ、共通の部分と libc、警告の設定、SDCC が誤ったコードを出すループの形を検査する
make test-host   # 共通の部分と libc を、ホストの C コンパイラでテストする
make test-host-san   # 同じテストを、メモリの誤りなどを見つける検査（ASan・UBSan）を付けて動かす
npm install      # 初めの 1 回: Vitest と TypeScript
make all test-apps link   # npm test の前に: 確認用のプログラムと、Z80-Lens へのリンク（external/z80-lens）
npm test         # Z80-Lens の core で OS とプログラムを動かす。道具とビルドもテストする
```

ビルド済みの OS のイメージと初期 FS は、[Releases](https://github.com/rex0220/lrexos/releases) にもあります（v1.0.0 から）。

OS は、コードが約 10.8 KiB、変数が約 0.9 KiB です。実測は [docs/architecture.md](docs/architecture.md) の付録 C にあります。

## ライセンス

MIT License。[LICENSE](LICENSE) を参照してください。
