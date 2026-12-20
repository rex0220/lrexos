/* SPDX-License-Identifier: MIT */
/*
 * libc の <string.h>（docs/syscall.md の 7.3）。8 つの関数は、標準の C と同じ引数と意味。
 */
#ifndef LREXOS_LIBC_STRING_H
#define LREXOS_LIBC_STRING_H

#include <stddef.h>

size_t strlen(const char *s);
int    strcmp(const char *a, const char *b);
int    strncmp(const char *a, const char *b, size_t n);
char  *strcpy(char *dst, const char *src);
char  *strchr(const char *s, int c);
void  *memcpy(void *dst, const void *src, size_t n);
void  *memset(void *s, int c, size_t n);
int    memcmp(const void *a, const void *b, size_t n);

#endif
