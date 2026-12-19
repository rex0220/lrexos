/* SPDX-License-Identifier: MIT */
/*
 * カーネルの小さな関数（文字列と数）。
 *
 * OS は libc をリンクしない（docs/abi-z80.md の 8.3）。乗除算の補助関数を呼ばない書き方にする
 * （docs/abi-z80.md の AB-06。OS は、実際に呼んだ補助関数だけを持つ）。
 */
#include "kernel.h"

uint16_t k_strlen(const char *s)
{
    const char *p = s;
    while (*p != '\0') {
        p++;
    }
    return (uint16_t)(p - s);
}

uint8_t k_streq(const char *a, const char *b)
{
    while (*a == *b) {
        if (*a == '\0') {
            return 1;
        }
        a++;
        b++;
    }
    return 0;
}

uint8_t k_format_u16(uint16_t value, char *buf)
{
    /* 割り算を使わず、10000・1000・100・10 を引いて数える */
    static const uint16_t powers[4] = {10000u, 1000u, 100u, 10u};
    uint8_t length = 0;
    uint8_t started = 0;
    uint8_t index;
    for (index = 0; index < 4; index++) {
        char digit = '0';
        while (value >= powers[index]) {
            value = (uint16_t)(value - powers[index]);
            digit++;
        }
        if (started || digit != '0') {
            buf[length++] = digit;
            started = 1;
        }
    }
    buf[length++] = (char)('0' + value);
    buf[length] = '\0';
    return length;
}

void k_format_hex16(uint16_t value, char *buf)
{
    static const char digits[] = "0123456789ABCDEF";
    buf[0] = digits[(value >> 12) & 0x0Fu];
    buf[1] = digits[(value >> 8) & 0x0Fu];
    buf[2] = digits[(value >> 4) & 0x0Fu];
    buf[3] = digits[value & 0x0Fu];
    buf[4] = '\0';
}
