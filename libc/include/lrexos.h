/* SPDX-License-Identifier: MIT */
/*
 * libc の、LrexOS に固有の宣言（docs/syscall.md の 7.2。SC-10、SC-11、SC-30）。
 *
 * - システムコールの包みは、OS の戻り値をそのまま返す（負の値は、エラー番号の符号を変えたもの）。errno は無い。
 *   アプリは if (fd < 0) で誤りを見分け、その値を lrx_perror に渡す。
 * - 定数・構造体・番号は、カーネルと共有するヘッダ（include/lrexos/ の errno.h・syscall.h・types.h）のものを使う。
 * - 数の 3 つの関数（lrx_format_dec・lrx_format_hex・lrx_parse_dec。SC-23）は、wc・head・hexdump が使う
 *   （Phase 4 Step 4。SC-30）。
 */
#ifndef LREXOS_LIBC_LREXOS_H
#define LREXOS_LIBC_LREXOS_H

#include <stddef.h>
#include <stdint.h>

#include <lrexos/errno.h>
#include <lrexos/syscall.h>
#include <lrexos/types.h>

/* ---- システムコールの包み（3 章）---- */
void exit(int status); /* 戻らない。<stdlib.h> にも宣言する */
int  open(const char *path, int flags);
int  close(int fd);
int  read(int fd, void *buf, size_t len);
int  write(int fd, const void *buf, size_t len);
int  stat(const char *path, lrx_stat_t *st);
int  unlink(const char *path);
int  mkdir(const char *path);
int  opendir(const char *path);
int  readdir(int fd, lrx_dirent_t *ent);
int  closedir(int fd);
int  uname(lrx_utsname_t *name);

/* 引数のブロックを渡して RST 08h を実行する（docs/abi-z80.md の 5 章。libc/arch/z80/syscall.s） */
int lrx_syscall(const lrx_sysargs_t *args);

/* ---- そのほか（7.2）---- */
/* len バイトをすべて書く。全部書けたら 0、write がエラーを返したら、その負の値（SC-21） */
int lrx_write_all(int fd, const void *buf, size_t len);
/* エラーの文。error は負でも正でもよい。表に無ければ "Unknown error" */
const char *lrx_strerror(int error);
/* "<name>: <文>" と改行を FD 2 に書く */
void lrx_perror(const char *name, int error);

/* ---- 数の関数（7.2、SC-23。32 ビットの乗除算を使わない）---- */
/* value を 10 進にして buf に書き、NUL で終える。文字の数（1〜10）を返す。buf は 11 バイト以上 */
int lrx_format_dec(char *buf, unsigned long value);
/* value の下位 digits 桁（1〜8）を、0 で埋めた大文字の 16 進にして buf に書く。範囲の外なら空の文字列 */
void lrx_format_hex(char *buf, unsigned long value, int digits);
/* s が 10 進の数字だけで、値が max 以下なら *value に入れて 0。ほかは *value を変えずに -EINVAL */
int lrx_parse_dec(const char *s, unsigned int max, unsigned int *value);

#endif
