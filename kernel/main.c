/* SPDX-License-Identifier: MIT */
/*
 * 初期化の順序と、起動の表示（docs/architecture.md の 3.1・3.7。要件 BOOT-01、BOOT-02）。
 */
#include <lrexos/bios.h>
#include <lrexos/version.h>

#include "../shell/shell.h"
#include "kernel.h"

/* 起動のときの HostFS への接続の結果（0 か、負のエラー番号） */
static int16_t storage_status;

static void put_number(uint16_t value)
{
    char digits[6];
    (void)k_format_u16(value, digits);
    tty_puts(digits);
}

/* 起動の表示。ボードと CPU の名前は BIOS から受け取る（共通の部分には書かない）。 */
static void banner(uint16_t fs_version)
{
    const bios_info_t *info = bios_info();

    tty_puts("LrexOS v" LREXOS_VERSION "\n"
             "Copyright (c) 2026 rex0220\n"
             "Licensed under the MIT License.\n"
             "\n"
             "Platform : ");
    tty_puts(info->board);
    tty_puts("\nCPU      : ");
    tty_puts(info->cpu);
    tty_puts("\nMemory   : ");
    put_number(info->memory_kib);
    tty_puts(" KiB\nStorage  : ");
    if (storage_status >= 0) {
        tty_puts(info->storage);
        tty_puts(" (protocol ");
        put_number(fs_version);
        tty_puts(")");
    } else if (fs_version == 0) {
        tty_puts("none (");
        tty_puts(info->storage);
        tty_puts(" not found)");
    } else {
        tty_puts("none (");
        tty_puts(info->storage);
        tty_puts(" protocol ");
        put_number(fs_version);
        tty_puts(" not supported)");
    }
    tty_puts("\n\n");
}

void kmain(void)
{
    uint16_t fs_version;

    bios_init();
    /* 起動のたびに HostFS へ RESET を送り、版を確かめる。無くても、合わなくても、シェルは起動する。 */
    storage_status = bios_fs_connect(&fs_version);
    tty_init();
    k_fd_init(); /* FD 0〜2 を /dev/tty に、カレントディレクトリを / に */
    banner(fs_version);
    shell_run();
}

int16_t kernel_storage_status(void)
{
    return storage_status;
}

void kernel_reboot(void)
{
    /* Enter が CR LF のときに残る LF などを、新しい起動に持ち込まない。 */
    bios_console_cancel();
    bios_reboot();
}

void kernel_unexpected_rst(uint16_t address)
{
    char digits[5];
    k_format_hex16(address, digits);
    tty_puts("\nunexpected rst at 0x");
    tty_puts(digits);
    tty_puts("\n");
}
