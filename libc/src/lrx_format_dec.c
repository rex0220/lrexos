/* SPDX-License-Identifier: MIT */
/*
 * lrx_format_dec（docs/syscall.md の 7.2、SC-23）。value を 10 進の文字にして buf に書き、NUL で終える。
 *
 * - 上の桁の 0 は付けない（0 は "0"）。書いた文字の数（1〜10）を返す。buf は 11 バイト以上。
 * - 32 ビットの乗除算を使わない（libc は補助関数を持たない。docs/abi-z80.md AB-06）。10 の 9 乗〜10 を
 *   引ける回数で、上の桁から順に求める。最後の桁は、残った値そのもの。
 */
#include <lrexos.h>

/* 上の桁から順の 10 の累乗（1 の位は引かない） */
static const unsigned long powers[] = {
    1000000000UL, 100000000UL, 10000000UL, 1000000UL, 100000UL, 10000UL, 1000UL, 100UL, 10UL,
};

int lrx_format_dec(char *buf, unsigned long value)
{
    char         *next = buf;
    unsigned char index;
    for (index = 0; index < sizeof powers / sizeof powers[0]; index++) {
        unsigned long power = powers[index];
        char          digit = '0';
        while (value >= power) {
            value -= power;
            digit++;
        }
        if (digit != '0' || next != buf) {
            *next++ = digit;
        }
    }
    *next++ = (char)('0' + (char)value);
    *next   = '\0';
    return (int)(next - buf);
}
