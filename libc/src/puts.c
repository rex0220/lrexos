/* SPDX-License-Identifier: MIT */
/*
 * puts（docs/syscall.md の 7.3）。文字列を 1 回の write で、続けて改行を 1 回の write で、標準出力（FD 1）に書く。
 *
 * 成功すると 0 を返す。文字列の write が失敗するか、求めた長さより短ければ、改行を書かずに EOF を返す
 * （残りを書き直さない）。改行の write の失敗も EOF。
 */
#include <lrexos.h>
#include <stdio.h>
#include <string.h>

#define STDOUT_FD 1

int puts(const char *s)
{
    size_t length  = strlen(s);
    int    written = write(STDOUT_FD, s, length);
    if (written < 0 || (size_t)written != length) {
        return EOF;
    }
    if (write(STDOUT_FD, "\n", 1) != 1) {
        return EOF;
    }
    return 0;
}
