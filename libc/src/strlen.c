/* SPDX-License-Identifier: MIT */
/* strlen（docs/syscall.md の 7.3。標準の C と同じ）。 */
#include <string.h>

size_t strlen(const char *s)
{
    /* 長さは size_t で数える。Z80 の ptrdiff_t（16 ビットの int）に入らない、32,767 バイトを超える
       ポインターの差を取らない（docs/syscall.md の 7.4） */
    size_t length = 0;
    while (*s++ != '\0') {
        length++;
    }
    return length;
}
