/* SPDX-License-Identifier: MIT */
/* memset（docs/syscall.md の 7.3。標準の C と同じ。c を unsigned char にした値で埋め、s を返す）。 */
#include <string.h>

void *memset(void *s, int c, size_t n)
{
    unsigned char      *to   = (unsigned char *)s;
    const unsigned char byte = (unsigned char)c;
    while (n > 0) {
        *to++ = byte;
        n--;
    }
    return s;
}
