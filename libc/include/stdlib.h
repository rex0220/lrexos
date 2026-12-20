/* SPDX-License-Identifier: MIT */
/*
 * libc の <stdlib.h>（docs/syscall.md の 7.3）。動的なメモリ確保（malloc）は持たない（要件 MEM-04）。
 */
#ifndef LREXOS_LIBC_STDLIB_H
#define LREXOS_LIBC_STDLIB_H

#define EXIT_SUCCESS 0
#define EXIT_FAILURE 1

/* exit のシステムコール。戻らない（<lrexos.h> と同じ宣言） */
void exit(int status);

#endif
