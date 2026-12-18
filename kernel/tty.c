/* SPDX-License-Identifier: MIT */
/*
 * tty: コンソールの行の入力と出力（docs/syscall.md の 4.2・6 章。要件 CON-01〜CON-06）。
 *
 * - 出力: LF の前に CR を足す。ほかのバイトは変えない。
 * - 入力: 行の単位で受け、エコーする。BS と DEL で 1 文字を消す。CR・LF・CR LF は 1 つの改行。
 *   127 文字を超える分は受け付けない。TAB と 0x80 以上は文字として受け、ほかの制御文字は無視する。
 * - Ctrl-C は UART の Break で届く。入力を待つ繰り返しの中で見る（BIOS は待たない。docs/bios.md の BD-03）。
 *   Break のフラグが無いときの文字 0x03 は、ほかの制御文字と同じく無視する。
 */
#include <lrexos/bios.h>
#include <lrexos/errno.h>

#include "kernel.h"

#define CH_EOT 0x04u /* Ctrl-D */
#define CH_BS  0x08u
#define CH_TAB 0x09u
#define CH_LF  0x0Au
#define CH_CR  0x0Du
#define CH_DEL 0x7Fu

/* 1 行分のバッファ（最大 127 文字と LF）。tty に 1 つで、FD ごとには持たない（SC-14）。 */
static uint8_t line[K_LINE_MAX + 1];
static uint8_t line_length; /* バッファにある長さ（LF を含む）。0 は、読み残しが無い */
static uint8_t line_pos;    /* 次に返す位置 */
static uint8_t after_cr;    /* 直前に CR で行を決めた（SC-18）。直後の LF を 1 回だけ捨てる */

void tty_init(void)
{
    line_length = 0;
    line_pos = 0;
    after_cr = 0;
}

int16_t tty_write(const uint8_t *buf, uint16_t len)
{
    uint16_t left = len;
    while (left != 0) {
        uint8_t c = *buf++;
        if (c == CH_LF) {
            bios_console_putc(CH_CR);
        }
        bios_console_putc(c);
        left--;
    }
    return (int16_t)len;
}

void tty_puts(const char *s)
{
    (void)tty_write((const uint8_t *)s, k_strlen(s));
}

void tty_discard(void)
{
    line_length = 0;
    line_pos = 0;
}

void tty_interrupt(void)
{
    bios_console_cancel();
    tty_discard();
    after_cr = 0;
    tty_puts("^C\n");
}

/*
 * 1 行の入力を受けて、行の文字と LF をバッファに置く。長さ（LF を含む。1 以上）を返す。
 * Ctrl-C は -EINTR。行の先頭の Ctrl-D は、eof が 0 でなければ 0（EOF）を返し、0 なら無視する。
 */
static int16_t input_line(uint8_t eof)
{
    uint8_t length = 0;
    tty_discard();
    for (;;) {
        uint8_t c;
        /*
         * 文字があるかを先に見てから、Break を確かめる。Break と一緒に届いた文字（先に打った文字と、
         * 文字 0x03）は、読まずに捨てる。
         */
        uint8_t ready = bios_console_rx_ready();
        if (bios_console_break()) {
            tty_interrupt();
            return -EINTR;
        }
        if (!ready) {
            continue;
        }
        c = bios_console_getc();
        if (after_cr) {
            after_cr = 0;
            if (c == CH_LF) {
                continue; /* CR LF の LF。エコーもしない */
            }
        }
        if (c == CH_CR || c == CH_LF) {
            if (c == CH_CR) {
                after_cr = 1; /* 後の LF を待たずに、ここで行を決める */
            }
            tty_puts("\n");
            line[length++] = CH_LF;
            line_length = length;
            return (int16_t)length;
        }
        if (c == CH_EOT) {
            if (length == 0 && eof) {
                return 0;
            }
            continue;
        }
        if (c == CH_BS || c == CH_DEL) {
            if (length != 0) {
                length--;
                tty_puts("\b \b");
            }
            continue;
        }
        if (c < 0x20u && c != CH_TAB) {
            continue; /* ほかの制御文字は無視する */
        }
        if (length < K_LINE_MAX) {
            line[length++] = c;
            bios_console_putc(c);
        }
    }
}

int16_t tty_read(uint8_t *buf, uint16_t len)
{
    uint8_t count;
    uint8_t index;
    if (len == 0) {
        return 0;
    }
    if (line_pos == line_length) {
        int16_t got = input_line(1);
        if (got <= 0) {
            return got;
        }
    }
    count = (uint8_t)(line_length - line_pos);
    if (count > len) {
        count = (uint8_t)len;
    }
    for (index = 0; index < count; index++) {
        buf[index] = line[line_pos++];
    }
    if (line_pos == line_length) {
        tty_discard();
    }
    return (int16_t)count;
}

int16_t tty_read_line(char *buf)
{
    uint8_t count;
    uint8_t index;
    int16_t got = input_line(0);
    if (got < 0) {
        return got;
    }
    count = (uint8_t)(got - 1); /* 終わりの LF を除く */
    for (index = 0; index < count; index++) {
        buf[index] = (char)line[index];
    }
    buf[count] = '\0';
    tty_discard();
    return (int16_t)count;
}
