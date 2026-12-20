/* SPDX-License-Identifier: MIT */
/*
 * memcpy（docs/syscall.md の 7.3。標準の C と同じ。重なる範囲の動きは決めない）。dst を返す。
 * 構造体の代入で SDCC が呼ぶ ___memcpy は、libc/arch/z80/memcpy_struct.s にある（docs/abi-z80.md の 7.2）。
 */
#include <string.h>

void *memcpy(void *dst, const void *src, size_t n)
{
    unsigned char       *to   = (unsigned char *)dst;
    const unsigned char *from = (const unsigned char *)src;
    while (n > 0) {
        *to++ = *from++;
        n--;
    }
    return dst;
}
