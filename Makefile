# SPDX-License-Identifier: MIT
#
# LrexOS のビルド（SDCC 4.6.0 と sdasz80。docs/architecture.md の 5 章）。
#
#   make            OS のイメージ（build/lrexos.ihx）、記号の一覧（.noi）、リンカーのマップ（.map）、
#                   大きさの報告（build/size.txt）と、アプリ（build/bin/*.lrx）。大きさと配置が決まりに外れると、失敗する
#   make libc       libc のライブラリ（build/libc/lrexos.lib）
#   make apps       アプリ（build/bin/*.lrx。Phase 3 は hello）
#   make test-apps  確認用のアプリ（build/test-apps/*.lrx。tests/z80/apps/ から。npm test の前に作る）
#   make check      大きさと配置、共通の部分（SDCC の拡張と include）、警告の設定を検査する（Node が要る）
#   make test-host  共通の部分を、ホストの C コンパイラで組み立てて試す（SDCC は要らない）
#   make link       Z80-Lens の作業コピーへのリンク（external/z80-lens）を作る。npm test の前に要る
#   make clean      obj/ と build/ と、作ったヘッダを消す
#
# 途中の成果物の置き場所（OBJ）と、成果物の置き場所（BUILD）は、変えられる（ビルドのテストが使う）。
#
# SDCC に付属するライブラリはリンクしない（--nostdlib）。足りない補助関数があると、リンクが
# 未定義の記号で失敗する。そのときは、リンクの途中の成果物を残さない（要件 BLD-03）。

SDCC   ?= sdcc
SDAS   ?= sdasz80
SDAR   ?= sdar
HOSTCC ?= cc
NODE   ?= node

OBJ   ?= obj
BUILD ?= build

VERSION := $(shell cat VERSION)

# ---- SDCC の版（要件 BLD-01）。SDCC を使わない目標では確かめない ----
# 版の行の例: 「SDCC : mcs51/z80/... TD- 4.6.0 #16555 (Linux)」。前後が空白の x.y.z を取り出す。
# sed の式に「#」を書かない（GNU make の版によって、関数の中の「#」の扱いが違うため）。
SDCC_REQUIRED := 4.6.0
NO_SDCC_GOALS := clean link test-host check-common check-warnings
ifneq ($(filter-out $(NO_SDCC_GOALS),$(or $(MAKECMDGOALS),all)),)
SDCC_VERSION := $(shell $(SDCC) --version 2>/dev/null | sed -n 's/.* \([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\) .*/\1/p' | head -1)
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
ARCH_ASM   := arch/z80/head.s arch/z80/syscall.s arch/z80/helpers.s
BOARD_ASM  := boards/z80-lens/hostfs_xfer.s
BOARD_C    := boards/z80-lens/console.c boards/z80-lens/devices.c boards/z80-lens/hostfs.c
KERNEL_C   := kernel/main.c kernel/tty.c kernel/error.c kernel/klib.c kernel/fd.c kernel/device.c kernel/syscall.c \
              kernel/program.c
FS_C       := fs/path.c
SHELL_C    := shell/shell.c shell/parse.c shell/builtins.c
COMMON_C   := $(KERNEL_C) $(FS_C) $(SHELL_C)

GENERATED_H := include/lrexos/version.h
HEADERS     := $(wildcard include/lrexos/*.h kernel/*.h fs/*.h shell/*.h boards/z80-lens/*.h) $(GENERATED_H)

KERNEL_OBJS := $(ARCH_ASM:%.s=$(OBJ)/%.rel) $(BOARD_ASM:%.s=$(OBJ)/%.rel) $(BOARD_C:%.c=$(OBJ)/%.rel) \
               $(COMMON_C:%.c=$(OBJ)/%.rel)

.DELETE_ON_ERROR:
.PHONY: all kernel libc apps test-apps check check-size check-common check-warnings test-host link clean FORCE

all: kernel apps

FORCE:

# ---- 版のヘッダ（docs/architecture.md の 3.7）----
# 置き場所（OBJ・BUILD）を変えたビルドも、同じヘッダを使う。同時に動いたビルドが、書きかけを読まないように、
# 別の名前で書き終えてから、名前を変えて置く。
$(GENERATED_H): VERSION Makefile
	@printf '%s\n' \
	  '/* VERSION から make が作る。直接書き換えない。 */' \
	  '#ifndef LREXOS_VERSION_H' \
	  '#define LREXOS_VERSION_H' \
	  '#define LREXOS_VERSION "$(VERSION)"' \
	  '#endif' > $@.tmp.$$$$ && mv -f $@.tmp.$$$$ $@

# ---- コンパイル ----
$(OBJ)/%.rel: %.s Makefile
	@mkdir -p $(dir $@)
	$(SDAS) $(ASFLAGS) $@ $<

$(OBJ)/%.rel: %.c $(HEADERS) Makefile
	@mkdir -p $(dir $@)
	$(SDCC) $(CFLAGS) -c $< -o $@

# ---- リンク・成果物・大きさと配置の検査（docs/architecture.md の 2.3、AD-22）----
# 要件 BLD-02、BLD-03、BLD-05、MEM-02、MSR-01。
#
# 1 つの規則が、リンクし（obj/ に出力）、出力の 3 つ（.ihx・.noi・.map）を build/ に写し、写したものを
# 検査して、報告（build/size.txt）を書く。size.txt が「検査を通った成果物がそろっている」ことの印になる。
#   - build/ の 3 つのどれかが無ければ、必ずやり直す。どれかが size.txt より新しければ（make が、書き換え
#     られたと分かれば）、やり直して、リンクの出力で上書きする。時刻で分からない書き換えは、make check が
#     見つける（check-size は、必ず検査し直す）。
#   - 1 つの規則にまとめるのは、時刻の細かさが 1 秒の make（3.81）でも、リンクしたものを必ず検査するため
#     （リンク・写し・検査を別々の規則にすると、同じ秒のうちに作り直したものを、検査し直さないことがある）。
#
# SDCC は、未定義の記号でリンクが失敗しても .ihx・.noi・.map・.lk を残す（実測）。
# リンクの前に、この 4 つと前のビルドの成果物を消し、失敗したら、もう一度消してから、失敗で終わる。
# 検査が決まりに外れたときは、size.txt だけが残らない（道具が消す。写した 3 つは、調べられるように残す）。
LINK_OUT     := $(OBJ)/lrexos.ihx $(OBJ)/lrexos.noi $(OBJ)/lrexos.map
LINK_SIDE    := $(LINK_OUT) $(OBJ)/lrexos.lk
KERNEL_IMAGE := $(BUILD)/lrexos.ihx $(BUILD)/lrexos.noi $(BUILD)/lrexos.map
KERNEL_OUT   := $(KERNEL_IMAGE) $(BUILD)/size.txt

kernel: $(BUILD)/size.txt

ifneq ($(words $(wildcard $(KERNEL_IMAGE))),3)
$(BUILD)/size.txt: FORCE
endif

$(BUILD)/size.txt: $(KERNEL_OBJS) tools/check-size.ts VERSION $(wildcard $(KERNEL_IMAGE))
	@mkdir -p $(BUILD)
	@rm -f $(LINK_SIDE) $(KERNEL_OUT)
	$(SDCC) $(LDFLAGS) --code-loc $(OS_CODE_LOC) --data-loc $(OS_DATA_LOC) -o $(OBJ)/lrexos.ihx $(KERNEL_OBJS) \
	  || { rm -f $(LINK_SIDE); exit 1; }
	@cp $(LINK_OUT) $(BUILD)/
	$(NODE) tools/check-size.ts $(BUILD)/lrexos.map $(BUILD)/lrexos.noi $(BUILD)/lrexos.ihx $@ $(VERSION)

# ---- libc とアプリ（docs/abi-z80.md の 8 章、docs/architecture.md の 5.1・AD-29、docs/syscall.md の SC-30）----
# 要件 EXE-07、BLD-02〜BLD-04、SYS-07。
#
# libc は、1 つの関数を 1 つのオブジェクトにして、sdar でライブラリにまとめる（AB-08）。crt0 はライブラリに入れず、
# リンクの先頭に直接渡す。アプリは 1 つの C のファイルから作り、LRX の名前はファイルの名前とする。
# 認める警告は、アプリの warning 323 と、計画 16.3 の例のファイルの warning 85 だけ（AB-07）。libc には付けない。
#
# GNU Make 3.81 は、当てはまる型の規則のうち先に書いたものを使うので、libc とアプリのコンパイルは、対象を
# 列挙した規則（静的な型の規則）で書き、OS の規則（$(OBJ)/%.rel: %.c）と取り違えないようにする（AD-29）。
LIBC_CFLAGS := -mz80 --opt-code-size --Werror -Ilibc/include -Iinclude
APP_CFLAGS  := $(LIBC_CFLAGS) --disable-warning 323
APP_LDFLAGS := $(LDFLAGS) --code-loc 0x0100 --data-loc 0

LIBC_CRT0   := libc/arch/z80/crt0.s
LIBC_ASM    := $(sort $(filter-out $(LIBC_CRT0),$(wildcard libc/arch/z80/*.s)))
LIBC_C      := $(sort $(wildcard libc/src/*.c))
LIBC_HDRS   := $(wildcard libc/include/*.h) $(HEADERS)
LIBC_C_OBJS := $(LIBC_C:%.c=$(OBJ)/%.rel)
LIBC_OBJS   := $(LIBC_ASM:%.s=$(OBJ)/%.rel) $(LIBC_C_OBJS)
CRT0        := $(OBJ)/libc/arch/z80/crt0.rel
LIBC        := $(BUILD)/libc/lrexos.lib

# アプリ（Phase 4 で commands/*.c を足す）と、確認用のアプリ。ビルドのテストが、ほかのソースに変える
APP_C        ?= apps/hello/hello.c
TEST_APP_DIR ?= tests/z80/apps
TEST_APP_C   := $(sort $(wildcard $(TEST_APP_DIR)/*.c))
# 計画 16.3 の例を、書き換えずにコンパイルするファイル。このファイルだけに warning 85 を消す指定を足す
EXAMPLE_C        := $(TEST_APP_DIR)/example.c
EXAMPLE_WARNINGS := --disable-warning 85

APP_OBJS      := $(APP_C:%.c=$(OBJ)/%.rel)
TEST_APP_OBJS := $(TEST_APP_C:%.c=$(OBJ)/%.rel)
APP_LRX       := $(foreach src,$(APP_C),$(BUILD)/bin/$(basename $(notdir $(src))).lrx)
TEST_APP_LRX  := $(foreach src,$(TEST_APP_C),$(BUILD)/test-apps/$(basename $(notdir $(src))).lrx)

$(LIBC_C_OBJS): $(OBJ)/%.rel: %.c $(LIBC_HDRS) Makefile
	@mkdir -p $(dir $@)
	$(SDCC) $(LIBC_CFLAGS) -c $< -o $@

$(APP_OBJS): $(OBJ)/%.rel: %.c $(LIBC_HDRS) Makefile
	@mkdir -p $(dir $@)
	$(SDCC) $(APP_CFLAGS) -c $< -o $@

$(TEST_APP_OBJS): $(OBJ)/%.rel: %.c $(LIBC_HDRS) Makefile
	@mkdir -p $(dir $@)
	$(SDCC) $(APP_CFLAGS) $(if $(filter $(EXAMPLE_C),$<),$(EXAMPLE_WARNINGS)) -c $< -o $@

# ライブラリは、前のものを消してから、すべてのオブジェクトで作り直す（消した関数が残らない。AD-29）
libc: $(LIBC)

$(LIBC): $(LIBC_OBJS) Makefile
	@mkdir -p $(dir $@)
	@rm -f $@
	$(SDAR) -rc $@ $(LIBC_OBJS)

# アプリを 1 つ作る規則（AD-29）。$(1) = 置き場所の名前（bin・test-apps）、$(2) = アプリの名前、$(3) = オブジェクト。
# リンクの出力（.ihx・.noi・.map・.lk）は $(OBJ)/$(1)/ に置き、$(BUILD)/$(1)/ には .lrx だけを置く。
# リンクの前に、この 4 つと前の .lrx を消す。SDCC は、未定義の記号でリンクが失敗しても 4 つを残す（実測）ので、
# 失敗したら、もう一度消してから、失敗で終わる（要件 BLD-03）。lrx-builder は、失敗したら .lrx を自分で消す。
define APP_RULE
$$(BUILD)/$(1)/$(2).lrx: $(3) $$(CRT0) $$(LIBC) tools/lrx-builder.ts
	@mkdir -p $$(OBJ)/$(1) $$(BUILD)/$(1)
	@rm -f $$(OBJ)/$(1)/$(2).ihx $$(OBJ)/$(1)/$(2).noi $$(OBJ)/$(1)/$(2).map $$(OBJ)/$(1)/$(2).lk $$@
	$$(SDCC) $$(APP_LDFLAGS) -o $$(OBJ)/$(1)/$(2).ihx $$(CRT0) $(3) -L $$(BUILD)/libc -l lrexos.lib \
	  || { rm -f $$(OBJ)/$(1)/$(2).ihx $$(OBJ)/$(1)/$(2).noi $$(OBJ)/$(1)/$(2).map $$(OBJ)/$(1)/$(2).lk; exit 1; }
	$$(NODE) tools/lrx-builder.ts $$(OBJ)/$(1)/$(2).ihx $$(OBJ)/$(1)/$(2).noi $$@
endef
$(foreach src,$(APP_C),$(eval $(call APP_RULE,bin,$(basename $(notdir $(src))),$(src:%.c=$(OBJ)/%.rel))))
$(foreach src,$(TEST_APP_C),$(eval $(call APP_RULE,test-apps,$(basename $(notdir $(src))),$(src:%.c=$(OBJ)/%.rel))))

apps: $(APP_LRX)

test-apps: $(TEST_APP_LRX)

# ---- 検査（要件 BLD-04、BLD-05、BSP-05）----
check: check-size check-common check-warnings
	@echo "check: OK"

# check-size は、今 build/ にある 3 つを、時刻に頼らずに、必ず検査し直す（make が「新しい」と見ない
# 書き換えも見つける）。外れていれば、size.txt は消える（次の make が、リンクからやり直す）。
check-size: $(BUILD)/size.txt
	@$(NODE) tools/check-size.ts $(BUILD)/lrexos.map $(BUILD)/lrexos.noi $(BUILD)/lrexos.ihx $(BUILD)/size.txt $(VERSION)

# 共通の部分（docs/architecture.md の 1.2、AD-01）: SDCC の拡張を使わない。include するのは、
# <stdint.h>・<stddef.h>・<lrexos/*.h> と、共通の部分の自分たちのヘッダだけ（boards/ と arch/ を見ない）。
# 検査は tools/check-source.ts が行う（注釈と行の継続を見分ける。検査が動かなければ、合格にしない）。
# libc の C のソース（libc/src・libc/include）も、同じ検査に、libc の 4 つのヘッダを足して通す（docs/syscall.md の SC-30）。
COMMON_DIRS := $(wildcard kernel fs shell include)
LIBC_DIRS   := $(wildcard libc/src libc/include)

check-common:
	@$(NODE) tools/check-source.ts common $(COMMON_DIRS)
	@$(NODE) tools/check-source.ts libc $(LIBC_DIRS)
	@echo "check-common: OK"

# 警告（docs/abi-z80.md の 8.2）: OS と libc は --Werror で、警告を消す指定を 1 つも持たない。アプリは --Werror で、
# 消すのは warning 323 だけ。warning 85 を消すのは、計画 16.3 の例のファイル（EXAMPLE_C）の 1 つだけ。
# ソースの #pragma と _Pragma は、OS・libc・アプリ・確認用のアプリのどれにも置かない。
OS_DIRS  := $(wildcard arch boards kernel fs shell include)
APP_DIRS := $(wildcard libc apps commands $(TEST_APP_DIR))

check-warnings:
	@case " $(CFLAGS) " in *" --Werror "*) ;; *) echo "check: OS の CFLAGS に --Werror がありません" >&2; exit 1;; esac
	@case " $(CFLAGS) $(LDFLAGS) " in *disable-warning*) \
	  echo "check: OS のビルドに --disable-warning があります（docs/abi-z80.md の 8.2 の表に無い）" >&2; exit 1;; esac
	@case " $(LIBC_CFLAGS) " in *" --Werror "*) ;; *) echo "check: libc の LIBC_CFLAGS に --Werror がありません" >&2; exit 1;; esac
	@case " $(LIBC_CFLAGS) " in *disable-warning*) \
	  echo "check: libc のビルドに --disable-warning があります（docs/abi-z80.md の 8.2 の表に無い）" >&2; exit 1;; esac
	@case " $(APP_CFLAGS) " in *" --Werror "*) ;; *) echo "check: アプリの APP_CFLAGS に --Werror がありません" >&2; exit 1;; esac
	@case "$(words $(filter --disable-warning%,$(APP_CFLAGS) $(APP_LDFLAGS))) $(APP_CFLAGS) " in "1 "*" --disable-warning 323 "*) ;; *) \
	  echo "check: アプリのビルドの --disable-warning が、323 の 1 つだけではありません（docs/abi-z80.md の 8.2）" >&2; exit 1;; esac
	@case "$(words $(EXAMPLE_C)) $(EXAMPLE_WARNINGS)" in "1 --disable-warning 85") ;; *) \
	  echo "check: warning 85 を消す指定が、計画 16.3 の例のファイル 1 つだけのものではありません（docs/abi-z80.md の 8.2）" >&2; exit 1;; esac
	@$(NODE) tools/check-source.ts pragma $(OS_DIRS) $(APP_DIRS)
	@echo "check-warnings: OK"

# ---- ホストの C のテスト（docs/architecture.md の 6.1。要件 BSP-05、TST-01）----
HOST_CFLAGS := -std=c99 -Wall -Wextra -Werror -pedantic -Iinclude
HOST_BIOS   := tests/host/bios_test.c
HOST_HDRS   := $(wildcard tests/host/*.h)
# テストごとに、試す共通の部分のソースを決める。テスト用の BIOS は、どれにもリンクする。
HOST_SRC_tty   := kernel/tty.c kernel/klib.c
HOST_SRC_error := kernel/error.c
HOST_SRC_parse := shell/parse.c
HOST_SRC_shell := $(COMMON_C)
HOST_SRC_bios  :=
HOST_SRC_fs    := fs/path.c kernel/fd.c kernel/device.c kernel/tty.c kernel/klib.c
HOST_SRC_syscall := kernel/syscall.c $(HOST_SRC_fs)
HOST_SRC_program := kernel/program.c $(HOST_SRC_fs)
HOST_NAMES     := tty error parse shell bios fs syscall program
HOST_TESTS     := $(HOST_NAMES:%=$(BUILD)/host/test_%) $(BUILD)/host/test_libc

define HOST_TEST_RULE
$$(BUILD)/host/test_$(1): tests/host/test_$(1).c $$(HOST_BIOS) $$(HOST_SRC_$(1)) $$(HEADERS) $$(HOST_HDRS) Makefile
	@mkdir -p $$(dir $$@)
	$$(HOSTCC) $$(HOST_CFLAGS) -o $$@ tests/host/test_$(1).c $$(HOST_BIOS) $$(HOST_SRC_$(1))
endef
$(foreach name,$(HOST_NAMES),$(eval $(call HOST_TEST_RULE,$(name))))

# libc（docs/syscall.md の SC-30）: libc の C のソースは、ホストの C ライブラリと重ならない名前に変えて
# （tests/host/libc_names.h を -include で先に読む）、1 つずつコンパイルする。テストは、lrx_syscall を自分で持ち、
# エラーの文をカーネルと比べるために kernel/error.c をリンクする（テスト用の BIOS は使わない）。
HOST_LIBC_OBJS := $(LIBC_C:%.c=$(BUILD)/host/%.o)

$(HOST_LIBC_OBJS): $(BUILD)/host/%.o: %.c $(LIBC_HDRS) tests/host/libc_names.h Makefile
	@mkdir -p $(dir $@)
	$(HOSTCC) $(HOST_CFLAGS) -Ilibc/include -include tests/host/libc_names.h -c $< -o $@

$(BUILD)/host/test_libc: tests/host/test_libc.c kernel/error.c $(HOST_LIBC_OBJS) $(HEADERS) $(HOST_HDRS) $(LIBC_HDRS) Makefile
	@mkdir -p $(dir $@)
	$(HOSTCC) $(HOST_CFLAGS) -o $@ tests/host/test_libc.c kernel/error.c $(HOST_LIBC_OBJS)

test-host: $(HOST_TESTS)
	@for t in $(HOST_TESTS); do "$$t" || exit 1; done

# ---- Z80-Lens への参照（要件 REL-03）----
# 既定はリポジトリの隣の作業コピー。テストが使う層（Z80_LENS_LAYERS）が、z80-lens.ref（固定するコミット）と
# 作業コピーで違うときは、警告だけ出す（2 つのリポジトリを同時に直している途中を許す）。
# CI は、ref のコミットを external/z80-lens へ取り出す。
Z80_LENS_DIR    ?= ../z80-lens
Z80_LENS_LAYERS := src/core src/loader src/hostfs

link:
	@test -f "$(Z80_LENS_DIR)/src/core/index.ts" || { \
	  echo "link: Z80-Lens が見つかりません: $(Z80_LENS_DIR)（Z80_LENS_DIR で指定してください）" >&2; exit 1; }
	@mkdir -p external
	@ln -sfn "$$(cd "$(Z80_LENS_DIR)" && pwd)" external/z80-lens
	@ref=$$(cat z80-lens.ref); \
	  if ! git -C external/z80-lens diff --quiet "$${ref}" -- $(Z80_LENS_LAYERS) 2>/dev/null; then \
	    echo "link: 警告: Z80-Lens の作業コピーの $(Z80_LENS_LAYERS) が、z80-lens.ref ($${ref}) と違います" >&2; fi

clean:
	rm -rf $(OBJ) $(BUILD) $(GENERATED_H)
