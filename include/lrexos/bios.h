/* SPDX-License-Identifier: MIT */
/*
 * BIOS の API（docs/bios.md。要件 BSP-01〜BSP-06）。
 *
 * 共通のカーネル（kernel/・fs/・shell/）は、ボードと CPU に固有の部分を、このヘッダの関数だけで呼ぶ。
 * 実装は、Z80-Lens 用が boards/z80-lens/ と arch/z80/、ホストのテスト用が tests/host/ にある。
 *
 * - 失敗することがある関数は int16_t を返す。0 以上は成功、負の値はエラー番号の符号を変えたもの（BD-01）。
 * - BIOS は入力を待たない。割り込みを使わない。渡されたポインタを、呼び出しの後まで持たない。
 */
#ifndef LREXOS_BIOS_H
#define LREXOS_BIOS_H

#include <stdint.h>

#include <lrexos/types.h>

/* ファイルとディレクトリの種類（HostFS の値と同じ） */
#define BIOS_TYPE_FILE 1
#define BIOS_TYPE_DIR  2

/* bios_fs_open の mode（ビットの組み合わせ。HostFS の OPEN の値と同じ） */
#define BIOS_O_READ   0x01
#define BIOS_O_WRITE  0x02
#define BIOS_O_CREATE 0x04
#define BIOS_O_TRUNC  0x08
#define BIOS_O_APPEND 0x10

#define BIOS_NAME_MAX 63    /* 名前の最大のバイト数（NUL を除く） */
#define BIOS_PATH_MAX 127   /* パスの最大のバイト数（NUL を除く） */
#define BIOS_IO_MAX   32767 /* read / write の 1 回の最大の長さ */

/* stat と readdir の結果は、LrexOS の構造体（docs/syscall.md の 2.3）と同じ型（BD-09） */
typedef lrx_stat_t   bios_stat_t;   /* type は BIOS_TYPE_FILE か BIOS_TYPE_DIR。size はディレクトリなら 0 */
typedef lrx_dirent_t bios_dirent_t; /* 上と同じ 2 つと、NUL で終わる name（最大 BIOS_NAME_MAX バイト） */

typedef struct {
    const char *board;      /* 例: "Z80-Lens"（起動の表示の Platform） */
    const char *cpu;        /* 例: "Z80"（起動の表示の CPU） */
    const char *machine;    /* 例: "z80"（uname の CPU の名前） */
    const char *storage;    /* 例: "HostFS"（起動の表示の Storage） */
    uint16_t    memory_kib; /* 例: 64 */
} bios_info_t;

/* ---- 初期化・情報・再起動（docs/bios.md の 3 章）---- */
void               bios_init(void);
const bios_info_t *bios_info(void);
void               bios_reboot(void); /* 戻らない */
void               bios_halt(void);   /* 戻らない */

/* ---- コンソール（4 章）---- */
uint8_t bios_console_rx_ready(void);  /* 読める文字があれば 1。待たない */
uint8_t bios_console_getc(void);      /* 待たない。先に rx_ready が 1 であることを確かめる */
void    bios_console_putc(uint8_t c); /* 値を変えずに送る */
uint8_t bios_console_break(void);     /* Break（Ctrl-C）が来ていれば 1。フラグを消さない */
void    bios_console_cancel(void);    /* Break を消し、読んでいない受信の文字をすべて捨てる */

/* ---- LED と DIP スイッチ（5 章）---- */
void    bios_led_write(uint8_t value);
uint8_t bios_dip_read(void);

/* ---- ファイルのバックエンド（6 章）---- */
int16_t bios_fs_connect(uint16_t *version);

int16_t bios_fs_open(const char *path, uint8_t mode);
int16_t bios_fs_close(uint8_t handle);
int16_t bios_fs_read(uint8_t handle, uint8_t *buf, uint16_t len);
int16_t bios_fs_write(uint8_t handle, const uint8_t *buf, uint16_t len);
int16_t bios_fs_stat(const char *path, bios_stat_t *st);
int16_t bios_fs_unlink(const char *path);
int16_t bios_fs_mkdir(const char *path);
int16_t bios_fs_opendir(const char *path);
int16_t bios_fs_readdir(uint8_t handle, bios_dirent_t *ent);
int16_t bios_fs_closedir(uint8_t handle);

/* v1.0 では実装しない。常に -ENOSYS を返す（BD-08） */
int16_t bios_fs_seek(uint8_t handle, uint32_t offset);
int16_t bios_fs_rename(const char *old_path, const char *new_path);
int16_t bios_fs_rmdir(const char *path);

#endif
