/* SPDX-License-Identifier: MIT */
/*
 * Z80-Lens の BIOS: 初期化とコンソール（UART）。docs/bios.md の 3 章・4 章。
 *
 * BIOS は入力を待たず、1 バイトをそのまま運ぶ。待つ繰り返し・エコー・改行の変換は、
 * カーネルの tty（kernel/tty.c）が受け持つ（BD-03）。
 */
#include <lrexos/bios.h>

#include "board.h"

static __sfr __at(PORT_UART_DATA) uart_data;
static __sfr __at(PORT_UART_STATUS) uart_status; /* 読むと状態、書くと制御 */

void bios_init(void)
{
    /* Break のフラグだけを消す。受信 FIFO は消さない（起動の前に打たれた文字を残す）。 */
    uart_status = UART_CONTROL_CLEAR_BREAK;
}

uint8_t bios_console_rx_ready(void)
{
    return (uint8_t)((uart_status & UART_STATUS_RX_READY) != 0);
}

uint8_t bios_console_getc(void)
{
    return uart_data;
}

void bios_console_putc(uint8_t c)
{
    /* Z80-Lens の UART は、いつでも送れる。ほかのボードへ移すときのために、送れるかを見る。 */
    while ((uart_status & UART_STATUS_TX_READY) == 0) {
    }
    uart_data = c;
}

uint8_t bios_console_break(void)
{
    return (uint8_t)((uart_status & UART_STATUS_BREAK) != 0);
}

void bios_console_cancel(void)
{
    /* 受信 FIFO を空にし、Break を消す。1 回の書き込みで行う（docs/architecture.md の 3.6）。 */
    uart_status = UART_CONTROL_CLEAR_RX | UART_CONTROL_CLEAR_BREAK;
}
