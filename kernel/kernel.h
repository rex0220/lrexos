/* SPDX-License-Identifier: MIT */
/*
 * カーネルの内部の API（共通の部分。docs/architecture.md の 1.3）。
 *
 * 常駐シェル（shell/）は、この API を直接呼ぶ（要件 SH-01）。アプリには見せない。
 * 共通の部分は、固定幅の整数型だけを使い、ポートの番号や SDCC の拡張を持ち込まない（要件 BSP-05）。
 */
#ifndef LREXOS_KERNEL_H
#define LREXOS_KERNEL_H

#include <stdint.h>

/* ---- 資源の上限（要件 MEM-05）---- */
#define K_LINE_MAX 127 /* コマンド行と、tty の 1 行の文字数（改行と NUL を除く） */
#define K_ARG_MAX  16  /* 引数の数（コマンド名を含む） */

/* ---- 小さな関数（kernel/klib.c）---- */
uint16_t k_strlen(const char *s);
/* 2 つの文字列が同じなら 1、違えば 0。 */
uint8_t k_streq(const char *a, const char *b);
/* 10 進にして buf に書き、NUL で終える。文字数を返す。buf は 6 バイト以上。 */
uint8_t k_format_u16(uint16_t value, char *buf);
/* 16 進 4 桁（大文字）にして buf に書き、NUL で終える。buf は 5 バイト以上。 */
void k_format_hex16(uint16_t value, char *buf);

/* ---- エラーの文（kernel/error.c。docs/syscall.md の 5 章）---- */
/* エラー番号の英語の文。負の値でも正の値でもよい。表に無ければ "Unknown error"。 */
const char *k_strerror(int16_t error);

/* ---- tty（kernel/tty.c。docs/syscall.md の 4.2）---- */
void tty_init(void);
/* len バイトをコンソールへ送る（LF の前に CR を足す）。len を返す。 */
int16_t tty_write(const uint8_t *buf, uint16_t len);
/* NUL で終わる文字列を送る（OS の表示のための近道）。 */
void tty_puts(const char *s);
/*
 * アプリの read: 行の単位で受け、多くても 1 行を返す（終わりの改行は LF）。
 * 行の先頭の Ctrl-D は 0（EOF）。Ctrl-C は、後始末（tty_interrupt）をして -EINTR。
 */
int16_t tty_read(uint8_t *buf, uint16_t len);
/*
 * シェルの行の入力: 1 行を受け、改行を除いて buf に置き、NUL で終える（buf は K_LINE_MAX + 1 バイト）。
 * 文字数を返す。Ctrl-C は、後始末をして -EINTR。Ctrl-D は無視する。
 */
int16_t tty_read_line(char *buf);
/* プログラムの終わりの後始末: 読み残しを捨てる（CR の印は残す）。 */
void tty_discard(void);
/* Ctrl-C の後始末: Break と受信の文字を捨て、行のバッファと CR の印を消し、コンソールに ^C と改行を出す。 */
void tty_interrupt(void);

/* ---- 起動（kernel/main.c）---- */
void kmain(void);                                /* arch/ の起動のコードが呼ぶ。戻らない */
/* 起動のときの HostFS への接続の結果。0 は接続できた。負の値はエラー番号（接続できていない）。 */
int16_t kernel_storage_status(void);
/* 受信してまだ読んでいない文字を捨ててから、起動し直す（docs/architecture.md の AD-20）。戻らない。 */
void kernel_reboot(void);
void kernel_unexpected_rst(uint16_t address);    /* arch/ が、予期しない RST で呼ぶ */

#endif
