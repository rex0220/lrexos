/* SPDX-License-Identifier: MIT */
/*
 * Z80-Lens の BIOS: ファイルのバックエンド（HostFS）。docs/bios.md の 6 章。
 *
 * Phase 1 は、接続（bios_fs_connect）だけを持つ。Phase 1 で使う Z80-Lens の cpm モードのボードには
 * HostFS が無いので、「無い」と答える。ファイルの操作（bios_fs_open など）は Phase 2 で足す。
 */
#include <lrexos/bios.h>
#include <lrexos/errno.h>

#include "board.h"

static __sfr __at(PORT_HOSTFS_COMMAND) hostfs_command; /* 読むと STATUS */
static __sfr __at(PORT_HOSTFS_ARG0) hostfs_arg0;
static __sfr __at(PORT_HOSTFS_ARG1) hostfs_arg1;

/* 接続したかどうかの印。接続していない間、ファイルの操作はポートに触らずに -EIO を返す。 */
static uint8_t connected;

int16_t bios_fs_connect(uint16_t *version)
{
    connected = 0;
    *version = 0;

    /* RESET を先に送る（前の転送の残りがあっても、必ず成功する。BD-05）。 */
    hostfs_command = HOSTFS_CMD_RESET;
    if (hostfs_command != HOSTFS_STATUS_OK) {
        return -EIO; /* HostFS が無い（未接続のポートは 0xFF） */
    }
    hostfs_command = HOSTFS_CMD_GET_VERSION;
    if (hostfs_command != HOSTFS_STATUS_OK) {
        return -EIO;
    }
    *version = (uint16_t)(hostfs_arg0 | ((uint16_t)hostfs_arg1 << 8));
    if (*version != HOSTFS_PROTOCOL_VERSION) {
        return -EIO; /* 版が合わない（*version は読んだ値のまま） */
    }
    connected = 1;
    return 0;
}
