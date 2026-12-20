/* SPDX-License-Identifier: MIT */
/*
 * lrx_format_hex（docs/syscall.md の 7.2、SC-23）。value の下位 digits 桁を、上の桁を 0 で埋めた大文字の 16 進に
 * して buf に書き、NUL で終える。
 *
 * - digits は 1〜8。範囲の外なら、空の文字列を書く（buf の 1 バイトだけを書く）。
 * - 下の桁から、4 ビットずつ右へずらして書く（ずらす量は定数なので、補助関数を呼ばない。docs/abi-z80.md 7.1）。
 */
#include <lrexos.h>

void lrx_format_hex(char *buf, unsigned long value, int digits)
{
    char *next;
    if (digits < 1 || digits > 8) {
        *buf = '\0';
        return;
    }
    next  = buf + digits;
    *next = '\0';
    while (next != buf) {
        unsigned char nibble = (unsigned char)(value & 0x0F);
        *--next = (char)(nibble < 10 ? '0' + nibble : 'A' - 10 + nibble);
        value >>= 4;
    }
}
