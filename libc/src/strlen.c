/* SPDX-License-Identifier: MIT */
/* strlen（docs/syscall.md の 7.3。標準の C と同じ）。 */
#include <string.h>

size_t strlen(const char *s)
{
    const char *end = s;
    while (*end != '\0') {
        end++;
    }
    return (size_t)(end - s);
}
