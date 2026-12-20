/* SPDX-License-Identifier: MIT */
/*
 * libc の <stdio.h>（docs/syscall.md の 7.3）。バッファを持たない（その場で write を呼ぶ）。
 *
 * 失敗の種類を返さないので、エラーの文を出すプログラムは、lrx_write_all か write を使う（SC-21）。
 */
#ifndef LREXOS_LIBC_STDIO_H
#define LREXOS_LIBC_STDIO_H

#define EOF (-1)

/* 1 バイトを標準出力に書く。成功すると、書いた値（0〜255）、失敗すると EOF */
int putchar(int c);
/* 文字列と改行を標準出力に書く。成功すると 0、失敗（短い書き込みを含む）すると EOF */
int puts(const char *s);

#endif
