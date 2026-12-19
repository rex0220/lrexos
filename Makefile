# SPDX-License-Identifier: MIT
#
# LrexOS のビルド（SDCC 4.6.0 と sdasz80。docs/architecture.md の 5 章）。
#
#   make            OS のイメージ（build/lrexos.ihx）と、記号の一覧（.noi）、リンカーのマップ（.map）
#   make test-host  共通の部分を、ホストの C コンパイラで組み立てて試す（SDCC は要らない）
#   make link       Z80-Lens の作業コピーへのリンク（external/z80-lens）を作る。npm test の前に要る
#   make clean      obj/ と build/ と、作ったヘッダを消す
#
# SDCC に付属するライブラリはリンクしない（--nostdlib）。足りない補助関数があると、リンクが
# 未定義の記号で失敗する。そのときは、リンクの途中の成果物を残さない（要件 BLD-03）。

SDCC   ?= sdcc
SDAS   ?= sdasz80
HOSTCC ?= cc

VERSION := $(shell cat VERSION)

# ---- SDCC の版（要件 BLD-01）。SDCC を使わない目標では確かめない ----
SDCC_REQUIRED := 4.6.0
NO_SDCC_GOALS := clean link test-host
ifneq ($(filter-out $(NO_SDCC_GOALS),$(or $(MAKECMDGOALS),all)),)
SDCC_VERSION := $(shell $(SDCC) --version 2>/dev/null | sed -n 's/.* \([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\) \#.*/\1/p' | head -1)
ifneq ($(SDCC_VERSION),$(SDCC_REQUIRED))
$(error SDCC $(SDCC_REQUIRED) が要ります（見つかった版: $(or $(SDCC_VERSION),なし)）)
endif
endif

# ---- 設定（docs/abi-z80.md の 8.1）----
# 警告は誤りにする（--Werror）。認める警告は docs/abi-z80.md の 8.2 の表だけ（OS には 1 つも無い）。
CFLAGS  := -mz80 --opt-code-size --Werror -Iinclude
LDFLAGS := -mz80 --no-std-crt0 --nostdlib
ASFLAGS := -plosgffw

OS_CODE_LOC := 0xA000
OS_DATA_LOC := 0xF000

# ---- OS のモジュール（docs/architecture.md の 1.3）。head は、領域の並びを決めるので先頭に置く ----
ARCH_ASM   := arch/z80/head.s arch/z80/helpers.s
BOARD_C    := boards/z80-lens/console.c boards/z80-lens/devices.c boards/z80-lens/hostfs.c
KERNEL_C   := kernel/main.c kernel/tty.c kernel/error.c kernel/klib.c
SHELL_C    := shell/shell.c shell/parse.c shell/builtins.c
COMMON_C   := $(KERNEL_C) $(SHELL_C)

GENERATED_H := include/lrexos/version.h
HEADERS     := $(wildcard include/lrexos/*.h kernel/*.h shell/*.h boards/z80-lens/*.h) $(GENERATED_H)

KERNEL_OBJS := $(ARCH_ASM:%.s=obj/%.rel) $(BOARD_C:%.c=obj/%.rel) $(COMMON_C:%.c=obj/%.rel)

.DELETE_ON_ERROR:
.PHONY: all kernel test-host link clean

all: kernel

kernel: build/lrexos.ihx

# ---- 版のヘッダ（docs/architecture.md の 3.7）----
$(GENERATED_H): VERSION Makefile
	@printf '%s\n' \
	  '/* VERSION から make が作る。直接書き換えない。 */' \
	  '#ifndef LREXOS_VERSION_H' \
	  '#define LREXOS_VERSION_H' \
	  '#define LREXOS_VERSION "$(VERSION)"' \
	  '#endif' > $@

# ---- コンパイル ----
obj/%.rel: %.s Makefile
	@mkdir -p $(dir $@)
	$(SDAS) $(ASFLAGS) $@ $<

obj/%.rel: %.c $(HEADERS) Makefile
	@mkdir -p $(dir $@)
	$(SDCC) $(CFLAGS) -c $< -o $@

# ---- リンク ----
# SDCC は、未定義の記号でリンクが失敗しても .ihx・.noi・.map・.lk を残す（実測）。
# 失敗したら、この 4 つと、前のビルドの成果物を消してから、失敗で終わる。
LINK_SIDE := obj/lrexos.ihx obj/lrexos.noi obj/lrexos.map obj/lrexos.lk
KERNEL_OUT := build/lrexos.ihx build/lrexos.noi build/lrexos.map

build/lrexos.ihx: $(KERNEL_OBJS)
	@mkdir -p build
	@rm -f $(LINK_SIDE) $(KERNEL_OUT)
	$(SDCC) $(LDFLAGS) --code-loc $(OS_CODE_LOC) --data-loc $(OS_DATA_LOC) -o obj/lrexos.ihx $(KERNEL_OBJS) \
	  || { rm -f $(LINK_SIDE) $(KERNEL_OUT); exit 1; }
	cp obj/lrexos.noi obj/lrexos.map build/
	cp obj/lrexos.ihx $@

# ---- ホストの C のテスト（docs/architecture.md の 6.1。要件 BSP-05、TST-01）----
HOST_CFLAGS := -std=c99 -Wall -Wextra -Werror -pedantic -Iinclude
HOST_BIOS   := tests/host/bios_test.c
HOST_HDRS   := $(wildcard tests/host/*.h)
# テストごとに、試す共通の部分のソースを決める。テスト用の BIOS は、どれにもリンクする。
HOST_SRC_tty   := kernel/tty.c kernel/klib.c
HOST_SRC_error := kernel/error.c
HOST_SRC_parse := shell/parse.c
HOST_SRC_shell := $(COMMON_C)
HOST_NAMES     := tty error parse shell
HOST_TESTS     := $(HOST_NAMES:%=build/host/test_%)

define HOST_TEST_RULE
build/host/test_$(1): tests/host/test_$(1).c $$(HOST_BIOS) $$(HOST_SRC_$(1)) $$(HEADERS) $$(HOST_HDRS) Makefile
	@mkdir -p $$(dir $$@)
	$$(HOSTCC) $$(HOST_CFLAGS) -o $$@ tests/host/test_$(1).c $$(HOST_BIOS) $$(HOST_SRC_$(1))
endef
$(foreach name,$(HOST_NAMES),$(eval $(call HOST_TEST_RULE,$(name))))

test-host: $(HOST_TESTS)
	@for t in $(HOST_TESTS); do ./$$t || exit 1; done

# ---- Z80-Lens への参照（要件 REL-03）----
# 既定はリポジトリの隣の作業コピー。テストが使う層（Z80_LENS_LAYERS）が、z80-lens.ref（固定するコミット）と
# 作業コピーで違うときは、警告だけ出す（2 つのリポジトリを同時に直している途中を許す）。
# CI は、ref のコミットを external/z80-lens へ取り出す。
Z80_LENS_DIR    ?= ../z80-lens
Z80_LENS_LAYERS := src/core src/loader

link:
	@test -f "$(Z80_LENS_DIR)/src/core/index.ts" || { \
	  echo "link: Z80-Lens が見つかりません: $(Z80_LENS_DIR)（Z80_LENS_DIR で指定してください）" >&2; exit 1; }
	@mkdir -p external
	@ln -sfn "$$(cd "$(Z80_LENS_DIR)" && pwd)" external/z80-lens
	@ref=$$(cat z80-lens.ref); \
	  if ! git -C external/z80-lens diff --quiet "$${ref}" -- $(Z80_LENS_LAYERS) 2>/dev/null; then \
	    echo "link: 警告: Z80-Lens の作業コピーの $(Z80_LENS_LAYERS) が、z80-lens.ref ($${ref}) と違います" >&2; fi

clean:
	rm -rf obj build $(GENERATED_H)
