/* SPDX-License-Identifier: MIT */
/*
 * strchr（docs/syscall.md の 7.3。標準の C と同じ）。c を char にした値を探す。終わりの NUL も探せる
 * （strchr(s, 0) は終わりの NUL の番地）。無ければ NULL。
 */
#include <string.h>

char *strchr(const char *s, int c)
{
    const char wanted = (char)c;
    for (;; s++) {
        if (*s == wanted) {
            return (char *)s;
        }
        if (*s == '\0') {
            return NULL;
        }
    }
}
