# SPDX-License-Identifier: MIT
#
# Phase 0 の試作（使い捨て。Phase 1 で消す）を SDCC 4.6.0 で組み立てる。
#
#   make        build/ の下に、試作のイメージ（.ihx）と記号の一覧（.noi）を作る
#   make clean  obj/ と build/ を消す
#
# SDCC のライブラリは使わない（--nostdlib）。足りない補助ルーチン（16bit の乗除算など）は、
# リンクが「Undefined Global」で失敗する（終了コード 1）。.DELETE_ON_ERROR で、そのときの .ihx を残さない。

SDCC ?= sdcc
SDAS ?= sdasz80

CFLAGS := -mz80 --opt-code-size
LDFLAGS := -mz80 --no-std-crt0 --nostdlib

.DELETE_ON_ERROR:
.PHONY: all clean

all: build/xfer.ihx build/kproto.ihx build/hello.ihx build/host_test

obj build:
	mkdir -p $@

obj/%.rel: src/%.s Makefile | obj
	$(SDAS) -plosgffw $@ $<

obj/%.rel: src/%.c Makefile | obj
	$(SDCC) $(CFLAGS) -c $< -o $@

# 1c: 転送ルーチンと READ / WRITE の手順。コードは 0x0100 から、変数は 0x8000 から。
build/xfer.ihx: obj/hostfs_xfer.rel obj/hostfs_proto.rel obj/sdcc_helpers.rel | build
	$(SDCC) $(LDFLAGS) --code-loc 0x0100 --data-loc 0x8000 -o obj/xfer.ihx $^
	cp obj/xfer.ihx obj/xfer.noi build/

# 1b: 常駐部分の骨格。ページ 0 は 0x0000 から（_HEADER）、コードと定数は 0xA000 から、変数は 0xF000 から。
KPROTO_C := kernel tty device fd bios_fs program path parse util
KPROTO_OBJS := obj/kproto_head.rel $(KPROTO_C:%=obj/kproto_%.rel) obj/hostfs_xfer.rel
KPROTO_H := src/kproto/kproto.h src/kproto/kernel.h

obj/kproto_head.rel: src/kproto/kproto_head.s Makefile | obj
	$(SDAS) -plosgffw $@ $<

obj/kproto_%.rel: src/kproto/%.c $(KPROTO_H) Makefile | obj
	$(SDCC) $(CFLAGS) -c $< -o $@

build/kproto.ihx: $(KPROTO_OBJS) | build
	$(SDCC) $(LDFLAGS) --code-loc 0xA000 --data-loc 0xF000 -o obj/kproto.ihx $(KPROTO_OBJS)
	cp obj/kproto.ihx obj/kproto.noi obj/kproto.map build/

# 1a / 1b: 外部の C プログラム（LRX にするのは、テストの側。tests/lrx.ts）。0x0100 から、変数はコードのすぐ後ろ。
APP_OBJS := obj/app_lrx_crt0.rel obj/app_libc_mini.rel obj/app_hello.rel

obj/app_%.rel: src/app/%.s Makefile | obj
	$(SDAS) -plosgffw $@ $<

obj/app_%.rel: src/app/%.c Makefile | obj
	$(SDCC) $(CFLAGS) -c $< -o $@

build/hello.ihx: $(APP_OBJS) | build
	$(SDCC) $(LDFLAGS) --code-loc 0x0100 --data-loc 0 -o obj/hello.ihx $(APP_OBJS)
	cp obj/hello.ihx obj/hello.noi obj/hello.map build/

# 共通の部分（パス・行の解析・小さな関数）を、ホストの C コンパイラで組み立てて試す（移植性の確認）。
HOSTCC ?= cc
HOST_CFLAGS := -std=c99 -Wall -Wextra -Werror -pedantic -Isrc/kproto
build/host_test: tests/host/test_kproto.c src/kproto/path.c src/kproto/parse.c src/kproto/util.c src/kproto/kproto.h Makefile | build
	$(HOSTCC) $(HOST_CFLAGS) -o $@ tests/host/test_kproto.c src/kproto/path.c src/kproto/parse.c src/kproto/util.c

clean:
	rm -rf obj build
