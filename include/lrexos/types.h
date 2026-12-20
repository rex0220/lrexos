/* SPDX-License-Identifier: MIT */
/*
 * カーネルと libc が共有する型と定数（docs/syscall.md の 2 章）。
 *
 * - フラグの値と、種類の 1・2 は、BIOS（bios.h）と HostFS の値と同じ（SC-09）。種類の 3 は、カーネルだけが作る。
 * - 構造体のバイトの並びは、Z80 の ABI v1 の約束（2.3。SDCC は詰め物を入れない）。ホストのコンパイラでは
 *   詰め物が入ることがあるので、ホストのテストは、メンバーの値と配列の大きさだけを確かめる。
 */
#ifndef LREXOS_TYPES_H
#define LREXOS_TYPES_H

#include <stdint.h>

/* ---- open のフラグ（2.1）---- */
#define O_READ   0x01
#define O_WRITE  0x02
#define O_CREATE 0x04
#define O_TRUNC  0x08
#define O_APPEND 0x10

/* ---- 種類（2.2）---- */
#define LRX_TYPE_FILE 1
#define LRX_TYPE_DIR  2
#define LRX_TYPE_DEV  3

/* ---- 上限（2.4。値の正本は要件 MEM-05、FS-02、SYS-04）---- */
#define LRX_PATH_MAX 127   /* パスの最大のバイト数（NUL を除く） */
#define LRX_NAME_MAX 63    /* 名前の最大のバイト数（NUL を除く） */
#define LRX_IO_MAX   32767 /* read・write の 1 回の最大の長さ */
#define LRX_FD_MAX   8     /* FD の数 */
#define LRX_ARG_MAX  16    /* 引数の数（コマンド名を含む） */

/* ---- 構造体（2.3）---- */
typedef struct {
    uint8_t  type; /* 種類 */
    uint32_t size; /* バイト数。ディレクトリとデバイスは 0 */
} lrx_stat_t;      /* 5 バイト */

typedef struct {
    uint8_t  type;
    uint32_t size;                   /* opendir の時点の値。ディレクトリとデバイスは 0 */
    char     name[LRX_NAME_MAX + 1]; /* 名前（1〜63 バイト）と NUL */
} lrx_dirent_t;                      /* 69 バイト */

typedef struct {
    char sysname[16]; /* OS の名前（LrexOS） */
    char release[16]; /* 版 */
    char machine[16]; /* CPU の名前 */
} lrx_utsname_t;      /* 48 バイト */

/*
 * 構造体の ABI の大きさ（2.3）。システムコールの層は、結果の範囲をこの値で検査する（ホストのコンパイラでは
 * sizeof が違う。docs/architecture.md の AD-27）。
 */
#define LRX_STAT_SIZE    5
#define LRX_DIRENT_SIZE  69
#define LRX_UTSNAME_SIZE 48

#endif
