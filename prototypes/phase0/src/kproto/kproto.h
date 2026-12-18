/* SPDX-License-Identifier: MIT */
/*
 * Phase 0 の試作 1b: v1.0 の常駐部分の骨格（大きさとスタックを測るためのもの。使い捨て）。
 * 共通の部分（path.c・parse.c・util.c）は、ホストの C コンパイラでも組み立てる（移植性の確認）。
 */
#ifndef KPROTO_H
#define KPROTO_H

#include <stdint.h>

/* 誤り（名前は POSIX から借りる。番号は独自。関数は負の値で返す） */
#define E_NOENT 2
#define E_IO 5
#define E_NOEXEC 8
#define E_BADF 9
#define E_NOMEM 12
#define E_FAULT 14
#define E_EXIST 17
#define E_NOTDIR 20
#define E_ISDIR 21
#define E_INVAL 22
#define E_MFILE 24
#define E_NOSPC 28
#define E_NAMETOOLONG 36
#define E_NOSYS 38
#define E_NOTEMPTY 39
#define E_INTR 4

#define PATH_MAX 128 /* NUL を含む */
#define NAME_MAX 63
#define LINE_MAX 128
#define ARG_MAX 16
#define FD_MAX 8

#define APP_START 0x0100u
#define APP_END 0xA000u /* ここから OS（ABI v1 で固定） */

/* ---- util.c ---- */
uint16_t k_strlen(const char *s);
int8_t k_strcmp(const char *a, const char *b);
void k_memcpy(void *dst, const void *src, uint16_t n);
void k_memset(void *dst, uint8_t value, uint16_t n);
/* 10 進。数字でない・範囲外は -1 */
int32_t k_parse_u16(const char *s, const char **end);
/* 10 進の文字列（buf は 6 バイト以上）。書いた長さを返す */
uint8_t k_format_u16(uint16_t value, char *buf);

/* ---- path.c ---- */
int16_t path_resolve(const char *cwd, const char *path, char *out);

/* ---- parse.c ---- */
typedef struct {
    char *argv[ARG_MAX + 1];
    uint8_t argc;
    char *input;  /* < の行き先（無ければ 0） */
    char *output; /* > / >> の行き先 */
    uint8_t append;
} command_t;
int16_t parse_line(char *line, command_t *cmd);

#endif
