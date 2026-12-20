/* SPDX-License-Identifier: MIT */
/* strcpy（docs/syscall.md の 7.3。標準の C と同じ。終わりの NUL も写し、dst を返す）。 */
#include <string.h>

char *strcpy(char *dst, const char *src)
{
    char *next = dst;
    while ((*next = *src) != '\0') {
        next++;
        src++;
    }
    return dst;
}
