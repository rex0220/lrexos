/* SPDX-License-Identifier: MIT */
/*
 * BIOS の定数のテスト（include/lrexos/bios.h）。docs/bios.md の 2 章、9 章の「定数」。
 *
 * 期待する値は、bios.h を見ずに、正本から書き写してある（別々に同じであることを確かめるため）。
 * - 名前・パスの長さ: 要件 FS-02（名前 1〜63 バイト、パス 127 バイトまで）
 * - read / write の 1 回の長さ: 要件 SYS-04（32,767 バイトまで）
 * - open のモードのビットと種類の値: docs/hostfs-protocol.md の 4.4・4.8（BD-02: プロトコルの値と同じ）
 */
#include <lrexos/bios.h>

#include "test.h"

TEST(lengths)
{
    CHECK_INT(BIOS_NAME_MAX, 63);
    CHECK_INT(BIOS_PATH_MAX, 127);
    CHECK_INT(BIOS_IO_MAX, 32767);
    /* 名前の配列は NUL の分を含む */
    CHECK_INT(sizeof(((bios_dirent_t *)0)->name), 64);
}

TEST(open_modes)
{
    CHECK_INT(BIOS_O_READ, 0x01);
    CHECK_INT(BIOS_O_WRITE, 0x02);
    CHECK_INT(BIOS_O_CREATE, 0x04);
    CHECK_INT(BIOS_O_TRUNC, 0x08);
    CHECK_INT(BIOS_O_APPEND, 0x10);
}

TEST(types)
{
    CHECK_INT(BIOS_TYPE_FILE, 1);
    CHECK_INT(BIOS_TYPE_DIR, 2);
}

int main(void)
{
    RUN(lengths);
    RUN(open_modes);
    RUN(types);
    return test_finish("test_bios");
}
