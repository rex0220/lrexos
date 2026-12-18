# Phase 0 の技術検証（使い捨ての試作）

ここにあるのは、Phase 0 の Step 1（技術検証）のための **使い捨ての試作** です。LrexOS の本体ではありません。
設計書（`docs/` の各文書）を書くための根拠を測るだけのもので、Phase 1 の着手時に、このフォルダーごと消します。

**検証の結果は [docs/architecture.md の付録 A](../../docs/architecture.md#付録-a-phase-0-の技術検証の記録) に記録しました。**
ここには動かし方だけを残します（結果を二重に持たない）。

## 動かし方

```sh
cd prototypes/phase0
npm install
npm run link          # external/z80-lens → ${Z80_LENS_DIR:-../../../z80-lens}（z80-lens.ref と HEAD が違えば警告）
make                  # SDCC 4.6.0 / sdasz80 で build/ に xfer・kproto・hello を作る
npm test              # Vitest（Z80-Lens の src/core を直接 import して動かす）
npm run typecheck     # Z80-Lens のソースも含めて strict で型検査
make build/host_test && ./build/host_test   # 共通部分をホストの C コンパイラで試す
```

- Z80-Lens: `z80-lens.ref` の SHA（`5cde5d0`、v1.7.0）で確かめた。Z80-Lens 本体には何も変更していない。
- 1d の比較で作った Z80-Lens への変更は、作業用の複製で作り、差分だけを `history-guard/` に置いた。

## 中身

| 場所 | 検証 |
|---|---|
| `tests/link.test.ts` | 1e: Z80-Lens の core を import して動かす |
| `probe/` | 1a: SDCC の呼び出し規約と補助関数（`sdcc -mz80 -S` で読む） |
| `src/hostfs_xfer.s`・`src/hostfs_proto.c`・`tests/xfer.test.ts` | 1c: `INIR` / `OTIR` の転送と速さ |
| `tests/history.test.ts`・`history-guard/` | 1d: 履歴の再生と分岐、方式 A と B の差分 |
| `src/kproto/`・`src/app/`・`tests/kproto.test.ts`・`tests/host/` | 1b（と 1a の全経路）: 常駐部分の骨格、LRX、システムコール |
