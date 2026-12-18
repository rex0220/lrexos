# LrexOS

**A small, portable and observable operating system.**

小型で、移植性があり、内部動作を観察できる Unix ライクなオペレーティングシステムです。
C 言語を主体とし、CPU 固有の部分だけをアセンブラで書きます。
最初の動作プラットフォームは、ブラウザーで動く Z80 シミュレーター [Z80-Lens](https://github.com/rex0220/z80-lens) です。
Linux や POSIX との互換ではなく、OS 全体を読んで、動かして、変えて、観察できる規模を目指します。

> **現在の状況: Phase 0（要件・技術検証・詳細仕様の確定）完了。**
> OS のコードはまだありません。実装は Phase 1 から始めます。
> 仕様は [docs/](docs/) にあります。入口は [docs/requirements.md](docs/requirements.md)（要件）と [docs/architecture.md](docs/architecture.md)（全体の設計）です。
> ベースラインの開発計画は [docs/LrexOS-development-plan-v0.4.md](docs/LrexOS-development-plan-v0.4.md) です。

English: [README.md](README.md)

## ライセンス

MIT License。[LICENSE](LICENSE) を参照してください。
