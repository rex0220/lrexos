/* SPDX-License-Identifier: MIT */
/* 試作 1b: コンソール（行の入力: エコー・後退・Ctrl-C・行頭の Ctrl-D で EOF） */
#include "kernel.h"

#define CH_ETX 0x03
#define CH_EOT 0x04
#define CH_BS 0x08
#define CH_DEL 0x7F
#define CH_CR 0x0D
#define CH_LF 0x0A

void tty_write(const char *buf, uint16_t len)
{
    while (len-- != 0) {
        char c = *buf++;
        if (c == '\n') {
            con_putc(CH_CR);
        }
        con_putc((uint8_t)c);
    }
}

void tty_puts(const char *s)
{
    tty_write(s, k_strlen(s));
}

/* 1 行を読む（終わりの改行は '\n' として入れる）。Ctrl-C は -E_INTR、行頭の Ctrl-D は 0（EOF）。 */
int16_t tty_read_line(char *buf, uint16_t size)
{
    uint16_t length = 0;
    for (;;) {
        uint8_t c = con_getc();
        if (c == CH_ETX) {
            con_break(); /* Break の印も消す */
            tty_puts("^C\n");
            return -E_INTR;
        }
        if (c == CH_EOT) {
            if (length == 0) {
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
        if (c == CH_CR || c == CH_LF) {
            tty_puts("\n");
            buf[length++] = '\n';
            return (int16_t)length;
        }
        if (c < 0x20u || c >= 0x7Fu) {
            continue; /* ASCII の印字できる文字だけ */
        }
        if (length + 2u < size) {
            buf[length++] = (char)c;
            con_putc(c);
        }
    }
}

int16_t tty_read(uint8_t *buf, uint16_t len)
{
    /* 標準入力が端末のとき: 1 行ずつ返す（試作では、行のバッファを持たず、len に収まる分だけ） */
    static char line[LINE_MAX];
    int16_t got = tty_read_line(line, sizeof line);
    if (got <= 0) {
        return got;
    }
    if ((uint16_t)got > len) {
        got = (int16_t)len;
    }
    k_memcpy(buf, line, (uint16_t)got);
    return got;
}
