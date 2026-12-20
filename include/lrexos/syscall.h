/* SPDX-License-Identifier: MIT */
/*
 * システムコールの番号と引数のブロック（docs/syscall.md の 1.2、docs/abi-z80.md の 5.1）。
 * カーネルと libc が共有する。
 *
 * - アプリは、7 バイトのブロックの番地を HL に入れて RST 08h を実行する。結果は DE（16 ビットの符号付き）。
 * - ブロックのバイトの並びは Z80 の ABI v1 の約束（位置 0 が番号、1・3・5 が a0・a1・a2。リトルエンディアン）。
 *   lrx_sysargs_t は、SDCC では詰め物が入らず、この並びになる。カーネルは構造体を使わず、1 バイトずつ読む
 *   （docs/architecture.md の AD-27）。
 */
#ifndef LREXOS_SYSCALL_H
#define LREXOS_SYSCALL_H

#include <stdint.h>

/* ---- 番号（1.2。0 と 13 以上は未定義で ENOSYS。SC-01）---- */
#define LRX_SYS_EXIT     1
#define LRX_SYS_OPEN     2
#define LRX_SYS_CLOSE    3
#define LRX_SYS_READ     4
#define LRX_SYS_WRITE    5
#define LRX_SYS_STAT     6
#define LRX_SYS_UNLINK   7
#define LRX_SYS_MKDIR    8
#define LRX_SYS_OPENDIR  9
#define LRX_SYS_READDIR  10
#define LRX_SYS_CLOSEDIR 11
#define LRX_SYS_UNAME    12

/* ---- 引数のブロック（abi-z80.md の 5.1。AB-03）---- */
#define LRX_SYSARGS_SIZE 7 /* ブロックのバイト数 */

typedef struct {
    uint8_t  number; /* 番号 */
    uint16_t a0;
    uint16_t a1;
    uint16_t a2;
} lrx_sysargs_t; /* 7 バイト（Z80） */

#endif
