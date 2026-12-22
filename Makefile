# SPDX-License-Identifier: MIT
#
# LrexOS のビルド（SDCC 4.6.0 と sdasz80。docs/architecture.md の 5 章）。
#
#   make            OS のイメージ（build/lrexos.ihx）、記号の一覧（.noi）、リンカーのマップ（.map）、
#                   大きさの報告（build/size.txt）と、アプリ（build/bin/*.lrx）と、初期 FS（build/rootfs.json）。
#                   大きさと配置が決まりに外れると、失敗する
#   make libc       libc のライブラリ（build/libc/lrexos.lib）
#   make apps       アプリ（build/bin/*.lrx。apps/ の hello とサンプルアプリ、commands/ の外部コマンド）
#   make rootfs     初期 FS のイメージ（build/rootfs.json。rootfs/ と、make apps のアプリから。毎回作り直す）
#   make test-apps  確認用のアプリ（build/test-apps/*.lrx。tests/z80/apps/ から。npm test の前に作る）
#   make check      大きさと配置、共通の部分と libc の C（SDCC の拡張と include）、警告の設定を検査する（Node が要る）
#   make test-host  共通の部分と libc の C を、ホストの C コンパイラで組み立てて試す（SDCC は要らない）
#   make test-host-san  同じテストを、メモリの誤りなどを見つける検査（ASan・UBSan）を付けて動かす
#   make link       Z80-Lens の作業コピーへのリンク（external/z80-lens）を作る。npm test の前に要る
#   make dist       配布物（build/dist/。OS のイメージ・記号の一覧・初期 FS・LICENSE・manifest.json）。コミットしてから、
#                   単独で動かす。HEAD のツリーを一時のディレクトリで作り直す（SDCC と Node は PATH から探す）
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
# dist は、ここでは確かめず、一時のディレクトリの中の make all が確かめる（ここで止まると、dist の後始末に届かない。
# docs/architecture.md の AD-35）。SDCC_REQUIRED は、コマンドの行と環境の変数で変えられない（override。make dist が
# マニフェストに書く版を、中の make all が確かめた版と同じに保つ。Codex D1-M01。tools/manifest.ts の定数と同じ値）。
override SDCC_REQUIRED := 4.6.0
NO_SDCC_GOALS := clean link test-host test-host-san check-common check-warnings check-loops dist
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
# 追うヘッダ（AD-29）: 決まったディレクトリと、C のソースのディレクトリの下の、すべての .h（下の階層を含む）。
# check-common が、共通の部分と libc の "…" の include を、その中に限る。
# $(call FIND_HDRS,<ディレクトリ>) は、無いディレクトリを飛ばす。
FIND_HDRS    = $(if $(strip $(1)),$(shell find $(1) -name '*.h' -type f 2>/dev/null))
HEADERS     := $(sort $(call FIND_HDRS,include arch boards kernel fs shell $(sort $(dir $(BOARD_C) $(COMMON_C)))) $(GENERATED_H))

OS_ASM_OBJS := $(ARCH_ASM:%.s=$(OBJ)/%.rel) $(BOARD_ASM:%.s=$(OBJ)/%.rel)
OS_C_OBJS   := $(BOARD_C:%.c=$(OBJ)/%.rel) $(COMMON_C:%.c=$(OBJ)/%.rel)
KERNEL_OBJS := $(OS_ASM_OBJS) $(OS_C_OBJS)

.DELETE_ON_ERROR:
.PHONY: all kernel libc apps rootfs test-apps check check-size check-common check-warnings check-loops test-host test-host-san link dist clean FORCE

all: kernel apps rootfs

FORCE:

# ---- 作ったときの入力の一覧（docs/architecture.md の AD-22・AD-29）----
# OS のイメージ・libc のライブラリ・各 .lrx・ホストの各テストは、作り終えたときに、作ったときの入力の一覧を
# $(INPUTS)/ に書く（作る前に消すので、失敗したら残らない）。Makefile を読むときに、書いた一覧と今の入力を、
# 並びも含めて比べ、違えば（無ければ）FORCE で必ず作り直す。ソースの一覧の変化（ソースを外した・足した・別の
# ファイルに変えた）は、時刻では分からない（GNU Make 3.81 の時刻は 1 秒の単位で、外したソースは、どの時刻も
# 新しくしない）。比べるだけで書かないので、make -n・make -q は一覧を変えない。一覧は、成果物と同じ BUILD の
# 下の inputs/ に、成果物の BUILD からのパスに .list を付けて置く（OBJ と BUILD を別々に変えても、ほかの成果物の
# 一覧を信用しない）。
# $(call STALE,<一覧のファイル>,<今の入力>) は、ファイルが無いか、中身が今の入力と違えば FORCE になる。
INPUTS    := $(BUILD)/inputs
SAME_LIST  = $(if $(subst x$(1),,x$(2))$(subst x$(2),,x$(1)),,same)
STALE      = $(if $(wildcard $(1)),$(if $(call SAME_LIST,$(strip $(shell cat $(1))),$(strip $(2))),,FORCE),FORCE)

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
# オブジェクトは、どれも対象を列挙した規則（静的な型の規則）で作る。挙げたソースが無ければ、古いオブジェクトが
# 残っていても、失敗する（型の規則は、ソースが無いと当てはまらず、make は残ったオブジェクトをそのまま使う。AD-29）。
# アセンブラの規則は、OS・libc・crt0 をまとめて 1 つにし、libc の節に置く（1 つのオブジェクトに 2 つの規則を当てない）。
$(OS_C_OBJS): $(OBJ)/%.rel: %.c $(HEADERS) Makefile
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
# 検査が通ったら、リンクの入力の一覧（並びが領域の並びを決める）を書く。違えば、リンクからやり直す（上の INPUTS）。
LINK_OUT     := $(OBJ)/lrexos.ihx $(OBJ)/lrexos.noi $(OBJ)/lrexos.map
LINK_SIDE    := $(LINK_OUT) $(OBJ)/lrexos.lk
KERNEL_IMAGE := $(BUILD)/lrexos.ihx $(BUILD)/lrexos.noi $(BUILD)/lrexos.map
KERNEL_OUT   := $(KERNEL_IMAGE) $(BUILD)/size.txt
OS_INPUTS    := $(INPUTS)/lrexos.list

kernel: $(BUILD)/size.txt

ifneq ($(words $(wildcard $(KERNEL_IMAGE))),3)
$(BUILD)/size.txt: FORCE
endif

$(BUILD)/size.txt: $(KERNEL_OBJS) $(call STALE,$(OS_INPUTS),$(KERNEL_OBJS)) tools/check-size.ts VERSION \
  $(wildcard $(KERNEL_IMAGE))
	@mkdir -p $(BUILD) $(INPUTS)
	@rm -f $(LINK_SIDE) $(KERNEL_OUT) $(OS_INPUTS)
	$(SDCC) $(LDFLAGS) --code-loc $(OS_CODE_LOC) --data-loc $(OS_DATA_LOC) -o $(OBJ)/lrexos.ihx $(KERNEL_OBJS) \
	  || { rm -f $(LINK_SIDE); exit 1; }
	@cp $(LINK_OUT) $(BUILD)/
	$(NODE) tools/check-size.ts $(BUILD)/lrexos.map $(BUILD)/lrexos.noi $(BUILD)/lrexos.ihx $@ $(VERSION)
	@printf '%s\n' '$(KERNEL_OBJS)' > $(OS_INPUTS)

# ---- libc とアプリ（docs/abi-z80.md の 8 章、docs/architecture.md の 5.1・AD-29、docs/syscall.md の SC-30）----
# 要件 EXE-07、BLD-02〜BLD-04、SYS-07。
#
# libc は、1 つの関数を 1 つのオブジェクトにして、sdar でライブラリにまとめる（AB-08）。crt0 はライブラリに入れず、
# リンクの先頭に直接渡す。アプリは 1 つの C のファイルから作り、LRX の名前はファイルの名前とする。
# 認める警告は、アプリの warning 323 と、計画 16.3 の例のファイルの warning 85 だけ（AB-07）。libc には付けない。
LIBC_CFLAGS := -mz80 --opt-code-size --Werror -Ilibc/include -Iinclude
APP_CFLAGS  := $(LIBC_CFLAGS) --disable-warning 323
APP_LDFLAGS := $(LDFLAGS) --code-loc 0x0100 --data-loc 0

LIBC_CRT0   := libc/arch/z80/crt0.s
# crt0 はライブラリに入れない（AB-08）。LIBC_CRT0 を別のソースに変えても、ここの crt0.s は入れない（AD-29）
LIBC_ASM    := $(sort $(filter-out $(LIBC_CRT0) %/crt0.s,$(wildcard libc/arch/z80/*.s)))
LIBC_C      := $(sort $(wildcard libc/src/*.c))
LIBC_HDRS   := $(sort $(call FIND_HDRS,libc $(sort $(dir $(LIBC_C)))) $(HEADERS))
# C のオブジェクトは、コンパイルの設定が用途で違うので、用途ごとの場所（lib・app・test-app）に、ソースのパスのまま
# 置く（同じソースを別の用途に使っても、ほかの設定のオブジェクトを使わない。AD-29）。アセンブラは OS と同じ設定。
# ライブラリに入れる順は、アセンブラ、C の順に、それぞれ名前の順（LIBC_C の書き順によらない。重なりは 1 つ）。
LIBC_C_OBJS := $(sort $(LIBC_C:%.c=$(OBJ)/lib/%.rel))
LIBC_ASM_OBJS := $(sort $(LIBC_ASM:%.s=$(OBJ)/%.rel))
LIBC_OBJS   := $(LIBC_ASM_OBJS) $(LIBC_C_OBJS)
CRT0        := $(LIBC_CRT0:%.s=$(OBJ)/%.rel)
LIBC        := $(BUILD)/libc/lrexos.lib

# アプリ（apps/<名前>/<名前>.c の hello とサンプルアプリ（AD-36）、commands/ の外部コマンド）と、確認用のアプリ。
# ビルドのテストが、ほかのソースに変える
APP_C        ?= $(sort $(wildcard apps/*/*.c)) $(sort $(wildcard commands/*.c))
TEST_APP_DIR ?= tests/z80/apps
TEST_APP_C   := $(sort $(wildcard $(TEST_APP_DIR)/*.c))
# 計画 16.3 の例を、書き換えずにコンパイルするファイル。このファイルだけに warning 85 を消す指定を足す
EXAMPLE_C        := $(TEST_APP_DIR)/example.c
EXAMPLE_WARNINGS := --disable-warning 85

# アプリのヘッダは、libc と OS のヘッダと、ソースのディレクトリの下のヘッダを追う（AD-29）
APP_HDRS      := $(sort $(call FIND_HDRS,$(sort $(dir $(APP_C)))) $(LIBC_HDRS))
TEST_APP_HDRS := $(sort $(call FIND_HDRS,$(sort $(dir $(TEST_APP_C)))) $(LIBC_HDRS))
APP_OBJS      := $(APP_C:%.c=$(OBJ)/app/%.rel)
TEST_APP_OBJS := $(TEST_APP_C:%.c=$(OBJ)/test-app/%.rel)
APP_LRX       := $(foreach src,$(APP_C),$(BUILD)/bin/$(basename $(notdir $(src))).lrx)
TEST_APP_LRX  := $(foreach src,$(TEST_APP_C),$(BUILD)/test-apps/$(basename $(notdir $(src))).lrx)

# アセンブラは、OS・libc・crt0 とも同じ設定なので、重なりを除いた 1 つの規則で作る（AD-29）
ASM_OBJS := $(sort $(OS_ASM_OBJS) $(LIBC_ASM_OBJS) $(CRT0))

$(ASM_OBJS): $(OBJ)/%.rel: %.s Makefile
	@mkdir -p $(dir $@)
	$(SDAS) $(ASFLAGS) $@ $<

$(LIBC_C_OBJS): $(OBJ)/lib/%.rel: %.c $(LIBC_HDRS) Makefile
	@mkdir -p $(dir $@)
	$(SDCC) $(LIBC_CFLAGS) -c $< -o $@

$(APP_OBJS): $(OBJ)/app/%.rel: %.c $(APP_HDRS) Makefile
	@mkdir -p $(dir $@)
	$(SDCC) $(APP_CFLAGS) -c $< -o $@

$(TEST_APP_OBJS): $(OBJ)/test-app/%.rel: %.c $(TEST_APP_HDRS) Makefile
	@mkdir -p $(dir $@)
	$(SDCC) $(APP_CFLAGS) $(if $(filter $(EXAMPLE_C),$<),$(EXAMPLE_WARNINGS)) -c $< -o $@

# ライブラリは、前のものを消してから、すべてのオブジェクトで作り直す（消した関数が残らない。AD-29）。
# オブジェクトが新しくなったときのほかに、入力の一覧（入れたオブジェクト）が変わったときも、作り直す（上の INPUTS）。
LIBC_MEMBERS := $(INPUTS)/libc/lrexos.lib.list

libc: $(LIBC)

$(LIBC): $(LIBC_OBJS) $(call STALE,$(LIBC_MEMBERS),$(LIBC_OBJS)) Makefile
	@mkdir -p $(dir $@) $(dir $(LIBC_MEMBERS))
	@rm -f $@ $(LIBC_MEMBERS)
	$(SDAR) -rc $@ $(LIBC_OBJS)
	@printf '%s\n' '$(LIBC_OBJS)' > $(LIBC_MEMBERS)

# アプリを 1 つ作る規則（AD-29）。$(1) = 置き場所の名前（bin・test-apps）、$(2) = アプリの名前、$(3) = オブジェクト。
# lrx-builder は、Intel HEX の読み方を check-size.ts と共有するので、両方の道具に依存する。リンクの入力の一覧を
# $(INPUTS)/$(1)/$(2).lrx.list に書き、今の入力と違えば、必ずリンクし直す（上の libc の規則。同じ名前の別のソースに
# 変えたときも、オブジェクトのパスが変わるので、リンクし直す）。
# リンクの出力（.ihx・.noi・.map・.lk）は、使ったライブラリと組なので、.lrx と同じ BUILD の $(APP_LINK)/$(1)/ に
# 置き（$(BUILD)/$(1)/ には .lrx だけ）、4 つのどれかが無ければ、リンクし直す（テストが .noi・.map を読む）。
# リンクの前に、この 4 つと、一覧のファイルと、前の .lrx を消す。SDCC は、未定義の記号でリンクが失敗しても
# 4 つを残す（実測）ので、失敗したら、もう一度消してから、失敗で終わる（要件 BLD-03）。lrx-builder は、失敗したら
# .lrx を自分で消す。
APP_LINK := $(BUILD)/link
# $(call APP_LINK_OUT,<置き場所>,<名前>) は、リンクの出力の 4 つのパス。
APP_LINK_OUT = $(foreach kind,ihx noi map lk,$(APP_LINK)/$(1)/$(2).$(kind))

define APP_RULE
$$(BUILD)/$(1)/$(2).lrx: $(3) $$(CRT0) $$(LIBC) $$(call STALE,$$(INPUTS)/$(1)/$(2).lrx.list,$(3) $$(CRT0) $$(LIBC_OBJS)) \
  $$(if $$(filter-out $$(wildcard $$(call APP_LINK_OUT,$(1),$(2))),$$(call APP_LINK_OUT,$(1),$(2))),FORCE) \
  tools/lrx-builder.ts tools/check-size.ts
	@mkdir -p $$(APP_LINK)/$(1) $$(BUILD)/$(1) $$(INPUTS)/$(1)
	@rm -f $$(call APP_LINK_OUT,$(1),$(2)) $$(INPUTS)/$(1)/$(2).lrx.list $$@
	$$(SDCC) $$(APP_LDFLAGS) -o $$(APP_LINK)/$(1)/$(2).ihx $$(CRT0) $(3) -L $$(BUILD)/libc -l lrexos.lib \
	  || { rm -f $$(call APP_LINK_OUT,$(1),$(2)); exit 1; }
	$$(NODE) tools/lrx-builder.ts $$(APP_LINK)/$(1)/$(2).ihx $$(APP_LINK)/$(1)/$(2).noi $$@
	@printf '%s\n' '$(3) $$(CRT0) $$(LIBC_OBJS)' > $$(INPUTS)/$(1)/$(2).lrx.list
endef
$(foreach src,$(APP_C),$(eval $(call APP_RULE,bin,$(basename $(notdir $(src))),$(src:%.c=$(OBJ)/app/%.rel))))
$(foreach src,$(TEST_APP_C),$(eval $(call APP_RULE,test-apps,$(basename $(notdir $(src))),$(src:%.c=$(OBJ)/test-app/%.rel))))

apps: $(APP_LRX)

test-apps: $(TEST_APP_LRX)

# 初期 FS（AD-30）。rootfs/ の中で消したファイルは、make の時刻の比べ方では分からないので、毎回作り直す
# （出力は中身だけで決まる）。build/bin/ を読まずに、APP_C のアプリの .lrx を渡す（外したアプリを入れない）
ROOTFS_DIR ?= rootfs

rootfs: $(APP_LRX) tools/fs-image.ts
	@mkdir -p $(BUILD)
	$(NODE) tools/fs-image.ts $(BUILD)/rootfs.json $(ROOTFS_DIR) $(APP_LRX)

# ---- 検査（要件 BLD-04、BLD-05、BSP-05）----
check: check-size check-common check-warnings check-loops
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
# 消すのは warning 323 だけ。warning 85 を消すのは、計画 16.3 の例のファイル（EXAMPLE_C。確認用のアプリの
# example.c）の 1 つだけ。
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
	@case "$(EXAMPLE_C)" in "$(TEST_APP_DIR)/example.c") ;; *) \
	  echo "check: warning 85 を消すファイル（$(EXAMPLE_C)）が、計画 16.3 の例（$(TEST_APP_DIR)/example.c）ではありません（docs/abi-z80.md の 8.2）" >&2; exit 1;; esac
	@$(NODE) tools/check-source.ts pragma $(OS_DIRS) $(APP_DIRS)
	@echo "check-warnings: OK"

# SDCC 4.6.0 が最初の判定を落としたコードを出す for の形（docs/abi-z80.md の 8.4 の AB-09）を、OS・libc・アプリ・
# 確認用のアプリの C に書かない。ホストの C コンパイラは正しいコードを出すので、ホストのテストでは見つからない。
# 見つける形は、実測した形より広く取る（拾ったものは while の形に直す）。
check-loops:
	@$(NODE) tools/check-source.ts loop $(OS_DIRS) $(APP_DIRS)
	@echo "check-loops: OK"

# ---- ホストの C のテスト（docs/architecture.md の 6.1。要件 BSP-05、TST-01）----
HOST_CFLAGS := -std=c99 -Wall -Wextra -Werror -pedantic -Iinclude
HOST_BIOS   := tests/host/bios_test.c
HOST_HDRS   := $(call FIND_HDRS,tests/host)
# テストごとに、試す共通の部分のソースを決める。テスト用の BIOS は、どれにもリンクする。
HOST_SRC_tty   := kernel/tty.c kernel/klib.c
HOST_SRC_error := kernel/error.c
HOST_SRC_parse := shell/parse.c
HOST_SRC_shell := $(COMMON_C)
HOST_SRC_random := $(COMMON_C)
HOST_SRC_bios  :=
HOST_SRC_fs    := fs/path.c kernel/fd.c kernel/device.c kernel/tty.c kernel/klib.c
HOST_SRC_syscall := kernel/syscall.c $(HOST_SRC_fs)
HOST_SRC_program := kernel/program.c $(HOST_SRC_fs)
HOST_NAMES     := tty error parse shell bios fs syscall program random
HOST_TESTS     := $(HOST_NAMES:%=$(BUILD)/host/test_%) $(BUILD)/host/test_libc

# どのテストも、組み立てたときの入力の一覧を $(INPUTS)/host/ に書き、違えば組み立て直す（上の INPUTS）。
define HOST_TEST_RULE
$$(BUILD)/host/test_$(1): tests/host/test_$(1).c $$(HOST_BIOS) $$(HOST_SRC_$(1)) \
  $$(call STALE,$$(INPUTS)/host/test_$(1).list,tests/host/test_$(1).c $$(HOST_BIOS) $$(HOST_SRC_$(1))) \
  $$(HEADERS) $$(HOST_HDRS) Makefile
	@mkdir -p $$(dir $$@) $$(INPUTS)/host
	@rm -f $$(INPUTS)/host/test_$(1).list
	$$(HOSTCC) $$(HOST_CFLAGS) -o $$@ tests/host/test_$(1).c $$(HOST_BIOS) $$(HOST_SRC_$(1))
	@printf '%s\n' 'tests/host/test_$(1).c $$(HOST_BIOS) $$(HOST_SRC_$(1))' > $$(INPUTS)/host/test_$(1).list
endef
$(foreach name,$(HOST_NAMES),$(eval $(call HOST_TEST_RULE,$(name))))

# libc（docs/syscall.md の SC-30）: libc の C のソースは、ホストの C ライブラリと重ならない名前に変えて
# （tests/host/libc_names.h を -include で先に読む）、1 つずつコンパイルする。テストは、lrx_syscall を自分で持ち、
# エラーの文をカーネルと比べるために kernel/error.c をリンクする（テスト用の BIOS は使わない）。
HOST_LIBC_OBJS := $(sort $(LIBC_C:%.c=$(BUILD)/host/%.o))
HOST_LIBC_IN   := tests/host/test_libc.c kernel/error.c $(HOST_LIBC_OBJS)

$(HOST_LIBC_OBJS): $(BUILD)/host/%.o: %.c $(LIBC_HDRS) tests/host/libc_names.h Makefile
	@mkdir -p $(dir $@)
	$(HOSTCC) $(HOST_CFLAGS) -Ilibc/include -include tests/host/libc_names.h -c $< -o $@

$(BUILD)/host/test_libc: $(HOST_LIBC_IN) $(call STALE,$(INPUTS)/host/test_libc.list,$(HOST_LIBC_IN)) \
  $(HEADERS) $(HOST_HDRS) $(LIBC_HDRS) Makefile
	@mkdir -p $(dir $@) $(INPUTS)/host
	@rm -f $(INPUTS)/host/test_libc.list
	$(HOSTCC) $(HOST_CFLAGS) -o $@ $(HOST_LIBC_IN)
	@printf '%s\n' '$(HOST_LIBC_IN)' > $(INPUTS)/host/test_libc.list

test-host: $(HOST_TESTS)
	@for t in $(HOST_TESTS); do "$$t" || exit 1; done

# 同じテストを、ASan（配列の外の読み書きなど）と UBSan（C の決まりに無い動き）を付けて動かす（AD-39）。
# 成果物は $(BUILD)/san/ に分ける。誤りを見つけたテストは、その場で 0 以外で終わる。
SAN_CFLAGS := -g -fsanitize=address,undefined -fno-sanitize-recover=all

test-host-san:
	@$(MAKE) test-host BUILD='$(BUILD)/san' HOST_CFLAGS='$(HOST_CFLAGS) $(SAN_CFLAGS)'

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

# ---- 配布物（docs/architecture.md の AD-35。要件 REL-04）----
# 単独で動かす（make dist all のように、ほかの目標と一緒に動かさない）。順は AD-35 の 1〜7。1 の後は、どこで
# 失敗しても、build/dist/ と一時のディレクトリを消し、理由を 1 行で出して、1 で終わる（make は 2 を返す）。消せな
# かったときは、消せなかったものを出す（消したとは書かない）。
# - HEAD のツリーを git archive で、リポジトリの外の一時のディレクトリに出し、環境を空にして（PATH と LC_ALL=C
#   だけを渡す）、既定の変数のまま make all を動かす。MAKEFLAGS も渡らないので、コマンドの行の変数は中に届かない。
#   前のビルドの build/・obj/ と、作業コピーの作ったヘッダは使わない。
# - 中の make には、外側と同じ make のプログラムを使う。レシピに $(MAKE) を直接書くと、make -n dist でもレシピが
#   動くので、別の名前（DIST_MAKE）を通す。
# - git archive は、tar のファイルに書いてから展開する（パイプでつなぐと、git archive の失敗を見落とす）。
# - 版は、作ったツリーの VERSION。SDCC の版は SDCC_REQUIRED（override で固定。中の make all が確かめた版。3 で作業
#   コピーに変更が無いことを確かめたので、一時のディレクトリの Makefile のものと同じ）。マニフェストは、作ったツリーの
#   tools/manifest.ts が書く。manifest.ts が 0 で終わっても、manifest.json が無ければ失敗とする。
# - DIST_DIR と DIST_FILES は、コマンドの行と環境の変数で変えられない（override。変えられると、1 の rm -rf が任意の
#   ディレクトリを消す。Codex D1-C01）。パスは引用符で囲む。
override DIST_DIR   := build/dist
override DIST_FILES := build/lrexos.ihx build/lrexos.noi build/rootfs.json LICENSE
DIST_MAKE := $(MAKE)

dist:
	@rm -rf '$(DIST_DIR)' || { echo "dist: $(DIST_DIR) を消せません" >&2; exit 1; }; \
	work=; \
	clean_up() { \
	  rm -rf '$(DIST_DIR)' || echo "dist: $(DIST_DIR) を消せませんでした" >&2; \
	  if [ -n "$$work" ]; then rm -rf "$$work" || echo "dist: 一時のディレクトリ $$work を消せませんでした" >&2; fi; \
	}; \
	fail() { echo "dist: $$1" >&2; clean_up; exit 1; }; \
	sha=$$(git rev-parse --verify --quiet HEAD 2>/dev/null) && [ -n "$$sha" ] || fail "git で HEAD のコミットを読めません"; \
	changes=$$(git status --porcelain --untracked-files=all 2>/dev/null) || fail "git で作業コピーの状態を読めません"; \
	[ -z "$$changes" ] || fail "コミットしていない変更があります（git status で確かめ、コミットしてから動かしてください）"; \
	tmp=$${TMPDIR:-/tmp}; \
	work=$$(mktemp -d "$${tmp%/}/lrexos-dist.XXXXXX") || fail "一時のディレクトリを作れません"; \
	git archive --format=tar -o "$$work/src.tar" "$$sha" || fail "git archive が失敗しました"; \
	{ mkdir "$$work/src" && tar -xf "$$work/src.tar" -C "$$work/src"; } || fail "git archive の出力を展開できません"; \
	(cd "$$work/src" && env -i PATH="$$PATH" LC_ALL=C $(DIST_MAKE) all) || fail "一時のディレクトリの make all が失敗しました"; \
	now=$$(git rev-parse --verify --quiet HEAD 2>/dev/null) || fail "git で HEAD のコミットを読み直せません"; \
	[ "$$now" = "$$sha" ] || fail "作っている間に HEAD が変わりました（$$sha → $$now）"; \
	changes=$$(git status --porcelain --untracked-files=all 2>/dev/null) || fail "git で作業コピーの状態を読み直せません"; \
	[ -z "$$changes" ] || fail "作っている間に作業コピーが変わりました"; \
	mkdir -p '$(DIST_DIR)' || fail "$(DIST_DIR) を作れません"; \
	for file in $(DIST_FILES); do cp "$$work/src/$$file" '$(DIST_DIR)/' || fail "$$file を写せません"; done; \
	version=$$(cat "$$work/src/VERSION") || fail "VERSION を読めません"; \
	$(NODE) "$$work/src/tools/manifest.ts" '$(DIST_DIR)' "$$version" "$$sha" '$(SDCC_REQUIRED)' || fail "マニフェストを書けません"; \
	test -f '$(DIST_DIR)/manifest.json' || fail "マニフェストがありません（tools/manifest.ts が書かずに終わった）"; \
	rm -rf "$$work" || fail "一時のディレクトリ $$work を消せません"

clean:
	rm -rf $(OBJ) $(BUILD) $(GENERATED_H)
