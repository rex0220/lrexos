#!/bin/sh
# SPDX-License-Identifier: MIT
#
# Z80-Lens の作業コピーへのリンク external/z80-lens を作る（Phase 0 の試作。1e の連携方式の検証）。
#
#   Z80_LENS_DIR  参照する Z80-Lens の作業コピー。既定はリポジトリの隣（<lrexos>/../z80-lens）。
#
# z80-lens.ref（固定するコミット）と作業コピーの HEAD が違うときは、警告だけ出して続ける
# （2 つのリポジトリを同時に直している途中を許すため）。CI では、ref のコミットを external/z80-lens へ
# 直接チェックアウトするので、このスクリプトは使わない。
set -eu

here=$(cd "$(dirname "$0")/.." && pwd)
root=$(git -C "$here" rev-parse --show-toplevel)
target=${Z80_LENS_DIR:-"$root/../z80-lens"}

if [ ! -f "$target/src/core/index.ts" ]; then
  echo "link-z80-lens: Z80-Lens が見つかりません: $target（Z80_LENS_DIR で指定してください）" >&2
  exit 1
fi
target=$(cd "$target" && pwd)

mkdir -p "$here/external"
ln -sfn "$target" "$here/external/z80-lens"

expected=$(cat "$here/z80-lens.ref")
actual=$(git -C "$target" rev-parse HEAD 2>/dev/null || echo unknown)
if [ "$expected" != "$actual" ]; then
  echo "link-z80-lens: 警告: z80-lens.ref は $expected、作業コピーの HEAD は $actual です" >&2
fi
echo "external/z80-lens -> $target"
