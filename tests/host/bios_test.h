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

/* bios_led_write で最後に書かれた値（まだ書かれていなければ 0）と、書かれた回数。 */
uint8_t bios_test_led(void);
int bios_test_led_writes(void);
/* bios_dip_read が返す値を決める（既定は 0）。 */
void bios_test_set_dip(uint8_t value);

/* bios_fs_connect の答えを決める（既定は、HostFS が無い: -EIO と版 0）。 */
void bios_test_set_storage(int16_t status, uint16_t version);

/*
 * OS からテストへ戻る場所。戻らない関数（入力を待ち続ける繰り返し、bios_reboot、bios_halt）から、
 * longjmp で戻る。setjmp の値で、何が起きたかが分かる。
 * 使い方: switch (setjmp(bios_test_return)) { case 0: OS の関数を呼ぶ; break; case BIOS_TEST_WAITING: ... }
 */
extern jmp_buf bios_test_return;
#define BIOS_TEST_WAITING 1 /* 入力を使い切った後も、OS が入力を待ち続けた */
#define BIOS_TEST_REBOOT  2 /* bios_reboot が呼ばれた */
#define BIOS_TEST_HALT    3 /* bios_halt が呼ばれた */

#endif
