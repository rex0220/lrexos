/* SPDX-License-Identifier: MIT */
/*
 * putchar（docs/syscall.md の 7.3）。c を unsigned char にした 1 バイトを、標準出力（FD 1）に write で書く。
 * 成功すると、その値（0〜255）を、失敗すると EOF を返す。
 */
#include <lrexos.h>
#include <stdio.h>

#define STDOUT_FD 1

int putchar(int c)
{
    unsigned char byte = (unsigned char)c;
    return write(STDOUT_FD, &byte, 1) == 1 ? (int)byte : EOF;
}
