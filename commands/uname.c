/* SPDX-License-Identifier: MIT */
/*
 * uname: OS の名前・版・CPU を 1 行に出す（要件 8.2、SYS-08。docs/syscall.md の SC-08、8 章、SC-21、SC-31）。
 *
 *   lrex:/$ uname
 *   LrexOS 0.4.0 z80
 *
 * - 3 つの文字列を空白 1 つでつなぎ、LF を付けた 1 行を、1 回の lrx_write_all で書く。
 * - 引数は使わない（あっても無視する。SC-24）。
 */
#include <lrexos.h>
#include <stdlib.h>
#include <string.h>

#define STDOUT_FD 1

static lrx_utsname_t names;
static char          line[sizeof names]; /* 15 文字の 3 つと、空白 2 つと LF の 48 バイトまで */

/* line の length の位置に、text と end の 1 文字を足す。新しい長さを返す */
static size_t append(size_t length, const char *text, char end)
{
    size_t size = strlen(text);
    memcpy(line + length, text, size);
    line[length + size] = end;
    return length + size + 1;
}

int main(void)
{
    int result = uname(&names);
    if (result == 0) {
        size_t length = append(0, names.sysname, ' ');
        length = append(length, names.release, ' ');
        length = append(length, names.machine, '\n');
        result = lrx_write_all(STDOUT_FD, line, length);
    }
    if (result < 0) {
        lrx_perror("uname", result);
        return EXIT_FAILURE;
    }
    return EXIT_SUCCESS;
}
