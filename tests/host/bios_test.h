/* SPDX-License-Identifier: MIT */
/*
 * ホストのテスト用の BIOS（docs/bios.md の 8 章。要件 BSP-04、TST-01）。
 *
 * 共通の部分をホストの C コンパイラでテストするときに、Z80-Lens 用の BIOS の代わりにリンクする。
 * コンソールは、用意した入力を順に渡し、出力を記録する。
 */
#ifndef LREXOS_HOST_BIOS_TEST_H
#define LREXOS_HOST_BIOS_TEST_H

#include <setjmp.h>
#include <stddef.h>
#include <stdint.h>

/* テストごとに、最初に呼ぶ。入力・出力・記録を空にする。 */
void bios_test_reset(void);

/*
 * コンソールに届く入力を、届く順に足す。1 回に足した分が、まとめて届く「ひとかたまり」になる。
 * かたまりは、OS が受信の文字を読み切って、次に「読める文字があるか」を尋ねたときに届く。
 */
void bios_test_input(const char *bytes, size_t length);
/* NUL で終わる文字列を足す。 */
void bios_test_type(const char *text);
/*
 * Break（Ctrl-C）を足す。フラグが立ち、with_character が 0 でなければ、文字 0x03 も受信に入る。
 * 直前に足したかたまりと一緒に届けたいときは、bios_test_input_with_break を使う。
 */
void bios_test_break(int with_character);
/* 文字の並びと Break が、同時に届く（先に打った文字が、読まれないうちに Ctrl-C）。 */
void bios_test_input_with_break(const char *bytes, size_t length);

/* OS がコンソールへ出したバイト（そのまま）と、その長さ。 */
const unsigned char *bios_test_output(void);
size_t bios_test_output_length(void);
/* 出力の記録を空にする。 */
void bios_test_clear_output(void);

/* まだ届けていない入力のかたまりの数と、届いたが読まれていない文字の数。 */
size_t bios_test_pending_chunks(void);
size_t bios_test_unread(void);
/* bios_console_cancel が呼ばれた回数。 */
int bios_test_cancel_count(void);
/* Break のフラグが立っているか。 */
int bios_test_break_flag(void);

/*
 * 入力を使い切った後も OS が待ち続けたら、ここへ戻る（待つ繰り返しが止まらなくなるのを防ぐ）。
 * 使い方: if (setjmp(bios_test_exhausted) == 0) { 入力を待つ関数を呼ぶ; } else { 待ち続けた; }
 */
extern jmp_buf bios_test_exhausted;

#endif
