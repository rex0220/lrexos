/* SPDX-License-Identifier: MIT */
/*
 * lrx_perror（docs/syscall.md の 7.2）。"<name>: <文>" と改行を、標準エラー出力（FD 2）に書く。
 *
 * 名前・": "・文・改行の 4 つを、この順に lrx_write_all で書く。途中で失敗したら、残りを書かずに戻る
 * （失敗を知らせる先が無い）。
 */
#include <lrexos.h>
#include <string.h>

#define STDERR_FD 2

void lrx_perror(const char *name, int error)
{
    const char *text = lrx_strerror(error);
    if (lrx_write_all(STDERR_FD, name, strlen(name)) == 0 && lrx_write_all(STDERR_FD, ": ", 2) == 0 &&
        lrx_write_all(STDERR_FD, text, strlen(text)) == 0) {
        (void)lrx_write_all(STDERR_FD, "\n", 1);
    }
}
