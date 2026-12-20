/* SPDX-License-Identifier: MIT */
/* strncmp（docs/syscall.md の 7.3。標準の C と同じ。バイトは unsigned char として比べる）。 */
#include <string.h>

int strncmp(const char *a, const char *b, size_t n)
{
    const unsigned char *x = (const unsigned char *)a;
    const unsigned char *y = (const unsigned char *)b;
    for (; n > 0; n--) {
        if (*x != *y || *x == '\0') {
            return (int)*x - (int)*y;
        }
        x++;
        y++;
    }
    return 0;
}
