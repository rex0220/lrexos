/* SPDX-License-Identifier: MIT */
/* strcmp（docs/syscall.md の 7.3。標準の C と同じ。バイトは unsigned char として比べる）。 */
#include <string.h>

int strcmp(const char *a, const char *b)
{
    const unsigned char *x = (const unsigned char *)a;
    const unsigned char *y = (const unsigned char *)b;
    while (*x != '\0' && *x == *y) {
        x++;
        y++;
    }
    return (int)*x - (int)*y;
}
