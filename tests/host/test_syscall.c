/* SPDX-License-Identifier: MIT */
/*
 * システムコールの振り分けのテスト（kernel/syscall.c）。
 * テスト用の BIOS の app_area と program_start・program_exit の代わり（docs/bios.md の 8 章）を使う。
 * レジスタ・スタック・番地の並びは、Z80 の実行テスト（tests/z80/syscall.test.ts）が確かめる。
 *
 * docs/syscall.md の 1.3（検査の順、SC-02）、1.4（番地の検査、SC-04）、3 章（各表の「番地」の行）、3.1（SC-05）、
 * 3.12（SC-08）、6 章（SC-16）、SC-01、SC-29（パイプの一時ファイルを守る）、10 章の「番号」「検査の順」「番地」
 * 「終了コード」「Ctrl-C」。
 * docs/abi-z80.md の AB-03（引数をすべて読んでから始める）。docs/architecture.md の 3.4、AD-27。
 * 要件 SYS-01〜SYS-04、SYS-08、EXE-05、CON-05、ERR-05、MEM-06、SH-07、TST-01。
 */
#include <lrexos/bios.h>
#include <lrexos/errno.h>
#include <lrexos/syscall.h>
#include <lrexos/types.h>
#include <lrexos/version.h>

#include "../../kernel/kernel.h"
#include "bios_test.h"
#include "test.h"

/* ---- 道具 ---- */

#define BLOCK  0x0200u /* 引数のブロックの、ふだんの置き場所 */
#define TEXT   0x0300u /* 文字列の置き場所 */
#define RESULT 0x0400u /* 結果の構造体の置き場所 */

/* テストの初め: テスト用の BIOS を空にし、tty と FD を起動の時の状態にする。HostFS に接続する。 */
static void start(void)
{
    bios_test_reset();
    bios_test_set_storage(0, 1);
    tty_init();
    k_fd_init();
}

static void poke(uint16_t address, const void *bytes, size_t length)
{
    memcpy(K_APP_PTR(address), bytes, length);
}

/* NUL まで置く */
static void poke_text(uint16_t address, const char *text)
{
    poke(address, text, strlen(text) + 1);
}

static void fill(uint16_t address, uint8_t value, size_t length)
{
    memset(K_APP_PTR(address), value, length);
}

/* 番地 address から length バイトに、位置ごとに違う値を置く。変わっていないかは unchanged で確かめる。 */
static uint8_t pattern_at(size_t index)
{
    return (uint8_t)(index * 7u + 0x11u);
}

static void fill_pattern(uint16_t address, size_t length)
{
    size_t index;
    for (index = 0; index < length; index++) {
        K_APP_PTR(address)[index] = pattern_at(index);
    }
}

static int unchanged(uint16_t address, size_t length)
{
    size_t index;
    for (index = 0; index < length; index++) {
        if (K_APP_PTR(address)[index] != pattern_at(index)) {
            return 0;
        }
    }
    return 1;
}

/* 番地 address に引数のブロックを置く（位置 0 が番号、1・3・5 が a0・a1・a2。リトルエンディアン）。 */
static void block_at(uint16_t address, uint8_t number, uint16_t a0, uint16_t a1, uint16_t a2)
{
    uint8_t bytes[LRX_SYSARGS_SIZE];
    bytes[0] = number;
    bytes[1] = (uint8_t)a0;
    bytes[2] = (uint8_t)(a0 >> 8);
    bytes[3] = (uint8_t)a1;
    bytes[4] = (uint8_t)(a1 >> 8);
    bytes[5] = (uint8_t)a2;
    bytes[6] = (uint8_t)(a2 >> 8);
    poke(address, bytes, sizeof bytes);
}

/* BLOCK にブロックを置いて呼ぶ（プログラムを終えない呼び出しに使う）。 */
static int16_t sys(uint8_t number, uint16_t a0, uint16_t a1, uint16_t a2)
{
    block_at(BLOCK, number, a0, a1, a2);
    return syscall_dispatch(BLOCK);
}

/* app_area を、番地のまま比べる。 */
#define CHECK_MEMORY(address, expected) CHECK_BYTES(K_APP_PTR(address), sizeof(expected) - 1, expected)

/* コンソールに出た分を比べる。 */
#define CHECK_OUTPUT(expected) CHECK_BYTES(bios_test_output(), bios_test_output_length(), expected)

/* ---- アプリの代わり（program_start が呼ぶ）---- */

/* app_call: 1 つのシステムコールを呼び、結果を app_result に置いて、app_return を main の戻り値にする。 */
static uint8_t  app_number;
static uint16_t app_a0;
static uint16_t app_a1;
static uint16_t app_a2;
static int16_t  app_result;
static uint16_t app_return;
static int      app_after; /* システムコールから戻った後の行に着いた */

static uint16_t app_call(uint16_t argc, uint16_t argv)
{
    (void)argc;
    (void)argv;
    app_result = sys(app_number, app_a0, app_a1, app_a2);
    app_after = 1;
    return app_return;
}

/* プログラムとして、1 つのシステムコールを呼ぶ。program_start の戻り値を返す。 */
static int16_t run_call(uint8_t number, uint16_t a0, uint16_t a1, uint16_t a2, uint16_t main_return)
{
    program_info_t info = {0x0100, 0x9F00, 1, 0x9F00};
    app_number = number;
    app_a0 = a0;
    app_a1 = a1;
    app_a2 = a2;
    app_result = 0x5555;
    app_return = main_return;
    app_after = 0;
    bios_test_set_app(app_call);
    return program_start(&info);
}

/* Break を、今すぐ届ける（フラグが立った状態にする）。 */
static void break_now(void)
{
    bios_test_break(0);
    CHECK_INT(bios_console_rx_ready(), 0);
    CHECK(bios_test_break_flag());
}

/* ---- 番号（SC-01）---- */

TEST(numbers)
{
    int calls;
    start();
    calls = bios_test_fs_total_calls();
    /* 0・13・255 は、ほかの引数が誤っていても ENOSYS（番号の検査は、番地の検査より先） */
    CHECK_INT(sys(0, 0x0000, 0x0000, 0xFFFF), -ENOSYS);
    CHECK_INT(sys(13, 0x0000, 0x0000, 0xFFFF), -ENOSYS);
    CHECK_INT(sys(255, 0x0000, 0x0000, 0xFFFF), -ENOSYS);
    CHECK_INT(bios_test_fs_total_calls(), calls);
    CHECK_INT(bios_test_output_length(), 0);
    /* 定義のある番号は、ENOSYS にならない（各表の結果になる） */
    CHECK_INT(sys(LRX_SYS_OPEN, 0x0000, O_READ, 0), -EFAULT);
    CHECK_INT(sys(LRX_SYS_CLOSE, 99, 0, 0), -EBADF);
    CHECK_INT(sys(LRX_SYS_READ, 99, 0x0000, 0), -EBADF);
    CHECK_INT(sys(LRX_SYS_WRITE, 99, 0x0000, 0), -EBADF);
    CHECK_INT(sys(LRX_SYS_STAT, 0x0000, RESULT, 0), -EFAULT);
    CHECK_INT(sys(LRX_SYS_UNLINK, 0x0000, 0, 0), -EFAULT);
    CHECK_INT(sys(LRX_SYS_MKDIR, 0x0000, 0, 0), -EFAULT);
    CHECK_INT(sys(LRX_SYS_OPENDIR, 0x0000, 0, 0), -EFAULT);
    CHECK_INT(sys(LRX_SYS_READDIR, 99, RESULT, 0), -EBADF);
    CHECK_INT(sys(LRX_SYS_CLOSEDIR, 99, 0, 0), -EBADF);
    CHECK_INT(sys(LRX_SYS_UNAME, 0x0000, 0, 0), -EFAULT);
    /* 番号の値（1.2） */
    CHECK_INT(LRX_SYS_EXIT, 1);
    CHECK_INT(LRX_SYS_UNAME, 12);
    CHECK_INT(LRX_SYSARGS_SIZE, 7);
}

/* ---- 引数のブロックの範囲（1.3 の順 2）---- */

TEST(block_range)
{
    static const uint16_t outside[] = {0x0000, 0x0001, 0x00FA, 0x00FF, 0x9FFA, 0x9FFF, 0xA000, 0xFFF9, 0xFFFF};
    size_t index;
    start();
    for (index = 0; index < sizeof outside / sizeof outside[0]; index++) {
        CHECK_INT(syscall_dispatch(outside[index]), -EFAULT);
    }
    /* 領域の端に収まるブロックは読める（close(99) は EBADF） */
    block_at(0x0100, LRX_SYS_CLOSE, 99, 0, 0);
    CHECK_INT(syscall_dispatch(0x0100), -EBADF);
    block_at(0x9FF9, LRX_SYS_CLOSE, 99, 0, 0);
    CHECK_INT(syscall_dispatch(0x9FF9), -EBADF);
    /* ブロックが外なら、番号によらない（番号 0 の ENOSYS より先） */
    block_at(0x9FF9, 0, 0, 0, 0);
    CHECK_INT(syscall_dispatch(0x9FFA), -EFAULT);
}

/* ---- 検査の順（1.3、SC-02、ERR-05）---- */

TEST(order)
{
    char long_name[129];
    start();
    /* 1.3 の例 */
    CHECK_INT(sys(LRX_SYS_READ, 99, 0x9FF0, 40000), -EFAULT);
    CHECK_INT(sys(LRX_SYS_READ, 99, 0x0100, 40000), -EBADF);
    /* 番地（順 4）は、k_* の検査（順 5）より先: パスの誤りは、フラグの誤りより先 */
    memset(long_name, 'a', 128);
    long_name[128] = 0;
    poke(TEXT, long_name, 128); /* NUL の無い 128 バイト */
    poke(TEXT + 128, "", 1);
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, 0xFF, 0), -ENAMETOOLONG);
    poke_text(TEXT, "/");
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, 0xFF, 0), -EINVAL);
    /* stat: a0（パス）が a1（結果）より先 */
    poke(TEXT, long_name, 128);
    CHECK_INT(sys(LRX_SYS_STAT, TEXT, 0xA000, 0), -ENAMETOOLONG);
    poke_text(TEXT, "/");
    CHECK_INT(sys(LRX_SYS_STAT, TEXT, 0xA000, 0), -EFAULT);
    CHECK_INT(sys(LRX_SYS_STAT, 0x0000, 0xA000, 0), -EFAULT);
    /* readdir・write: 結果・バッファの範囲が、FD の検査より先 */
    CHECK_INT(sys(LRX_SYS_READDIR, 99, 0x9FBC, 0), -EFAULT);
    CHECK_INT(sys(LRX_SYS_READDIR, 99, 0x9FBB, 0), -EBADF);
    CHECK_INT(sys(LRX_SYS_WRITE, 99, 0x9FFF, 2), -EFAULT);
    CHECK_INT(sys(LRX_SYS_WRITE, 99, 0x9FFF, 1), -EBADF);
    /* 範囲が通った後は、k_* の順（FD → 長さ） */
    CHECK_INT(sys(LRX_SYS_WRITE, 99, 0x0100, 40000), -EBADF);
    CHECK_INT(sys(LRX_SYS_WRITE, 1, 0x0100, 32768), -EINVAL);
}

/* ---- 範囲（1.4、SC-04）---- */

TEST(ranges)
{
    int16_t null_fd;
    start();
    fill(0x0100, 'A', 1);
    fill(0x9FFF, 'Z', 1);
    /* 始まりと終わりの境 */
    CHECK_INT(sys(LRX_SYS_WRITE, 1, 0x0100, 1), 1);
    CHECK_INT(sys(LRX_SYS_WRITE, 1, 0x00FF, 1), -EFAULT);
    CHECK_INT(sys(LRX_SYS_WRITE, 1, 0x00FF, 2), -EFAULT);
    CHECK_INT(sys(LRX_SYS_WRITE, 1, 0x9FFF, 1), 1);
    CHECK_INT(sys(LRX_SYS_WRITE, 1, 0x9FFF, 2), -EFAULT);
    CHECK_INT(sys(LRX_SYS_WRITE, 1, 0xA000, 1), -EFAULT);
    CHECK_OUTPUT("AZ");
    /* p + n が 16 ビットであふれる */
    CHECK_INT(sys(LRX_SYS_WRITE, 1, 0xFFFF, 2), -EFAULT);
    CHECK_INT(sys(LRX_SYS_WRITE, 1, 0x0200, 0xFFFF), -EFAULT);
    CHECK_INT(sys(LRX_SYS_WRITE, 1, 0x9F01, 0xFFFF), -EFAULT);
    /* NULL */
    CHECK_INT(sys(LRX_SYS_WRITE, 1, 0x0000, 1), -EFAULT);
    CHECK_INT(sys(LRX_SYS_READ, 0, 0x0000, 1), -EFAULT);
    /* 長さ 0 では、番地を検査しない（FD の検査は行う。入力を待たない） */
    CHECK_INT(sys(LRX_SYS_WRITE, 1, 0x0000, 0), 0);
    CHECK_INT(sys(LRX_SYS_WRITE, 1, 0xFFFF, 0), 0);
    CHECK_INT(sys(LRX_SYS_READ, 0, 0x0000, 0), 0);
    CHECK_INT(sys(LRX_SYS_WRITE, 99, 0x0000, 0), -EBADF);
    CHECK_INT(sys(LRX_SYS_READ, 1, 0xA000, 0), -EBADF); /* FD 1 は読むために開いていない */
    CHECK_OUTPUT("AZ");
    /* 領域の全体は範囲の検査を通り、長さの検査（32,767 まで）に当たる */
    null_fd = k_open("/dev/null", O_WRITE);
    CHECK_INT(null_fd, 3);
    CHECK_INT(sys(LRX_SYS_WRITE, 3, 0x0100, 0x9F00), -EINVAL);
    CHECK_INT(sys(LRX_SYS_WRITE, 3, 0x0100, 0x7FFF), 0x7FFF);
    CHECK_INT(sys(LRX_SYS_WRITE, 3, 0x2001, 0x7FFF), 0x7FFF); /* 終わりが 0x9FFF */
    CHECK_INT(sys(LRX_SYS_WRITE, 3, 0x2002, 0x7FFF), -EFAULT);
}

/* ---- パスの文字列（1.4）---- */

TEST(paths)
{
    char name[129];
    start();
    CHECK_INT(sys(LRX_SYS_OPEN, 0x0000, O_READ, 0), -EFAULT);
    CHECK_INT(sys(LRX_SYS_OPEN, 0x00FF, O_READ, 0), -EFAULT);
    CHECK_INT(sys(LRX_SYS_OPEN, 0xA000, O_READ, 0), -EFAULT);
    /* 領域の最後のバイトが NUL: 空のパス（ENOENT。番地の検査は通る） */
    fill(0x9FFF, 0, 1);
    CHECK_INT(sys(LRX_SYS_STAT, 0x9FFF, RESULT, 0), -ENOENT);
    /* 領域の端で終わらない文字列 */
    poke(0x9FFE, "ab", 2);
    CHECK_INT(sys(LRX_SYS_STAT, 0x9FFE, RESULT, 0), -EFAULT);
    fill(0x9F90, 'a', 0x70); /* 0x9F90〜0x9FFF に NUL が無い（128 バイトより短い） */
    CHECK_INT(sys(LRX_SYS_STAT, 0x9F90, RESULT, 0), -EFAULT);
    /* 128 バイトに NUL が無い → ENAMETOOLONG。127 バイトと NUL は通る */
    memset(name, 'a', 128);
    poke(TEXT, name, 128);
    fill(TEXT + 128, 0, 1);
    CHECK_INT(sys(LRX_SYS_STAT, TEXT, RESULT, 0), -ENAMETOOLONG);
    CHECK_INT(sys(LRX_SYS_UNLINK, TEXT, 0, 0), -ENAMETOOLONG);
    CHECK_INT(sys(LRX_SYS_MKDIR, TEXT, 0, 0), -ENAMETOOLONG);
    CHECK_INT(sys(LRX_SYS_OPENDIR, TEXT, 0, 0), -ENAMETOOLONG);
    /* "/" と 62 文字と "/" と 63 文字の 127 バイト（名前は 63 バイトまで。HostFS に無い → ENOENT） */
    name[0] = '/';
    memset(name + 1, 'a', 62);
    name[63] = '/';
    memset(name + 64, 'b', 63);
    name[127] = 0;
    poke(TEXT, name, 128);
    CHECK_INT(sys(LRX_SYS_STAT, TEXT, RESULT, 0), -ENOENT);
    /* パスが領域の最後の 128 バイトにちょうど収まる（NUL が 0x9FFF） */
    poke(0x9F80, name, 128);
    CHECK_INT(sys(LRX_SYS_STAT, 0x9F80, RESULT, 0), -ENOENT);
}

/* ---- 結果の範囲（3.6・3.10・3.12。ABI の大きさで検査する。AD-27）---- */

TEST(result_ranges)
{
    start();
    poke_text(TEXT, "/");
    CHECK_INT(LRX_STAT_SIZE, 5);
    CHECK_INT(LRX_DIRENT_SIZE, 69);
    CHECK_INT(LRX_UTSNAME_SIZE, 48);
    CHECK_INT(sys(LRX_SYS_STAT, TEXT, 0x9FFC, 0), -EFAULT);
    CHECK_INT(sys(LRX_SYS_STAT, TEXT, 0x00FF, 0), -EFAULT);
    CHECK_INT(sys(LRX_SYS_READDIR, 99, 0x9FBC, 0), -EFAULT);
    CHECK_INT(sys(LRX_SYS_READDIR, 99, 0x9FBB, 0), -EBADF);
    CHECK_INT(sys(LRX_SYS_UNAME, 0x9FD1, 0, 0), -EFAULT);
    CHECK_INT(sys(LRX_SYS_UNAME, 0x00FF, 0, 0), -EFAULT);
    CHECK_INT(sys(LRX_SYS_UNAME, 0x0000, 0, 0), -EFAULT);
}

/* ---- uname（3.12、SC-08）---- */

TEST(uname)
{
    char expected[LRX_UTSNAME_SIZE];
    start();
    fill(0x9FD0, 0xAA, LRX_UTSNAME_SIZE);
    CHECK_INT(sys(LRX_SYS_UNAME, 0x9FD0, 0, 0), 0);
    memset(expected, 0, sizeof expected);
    memcpy(expected, "LrexOS", 6);
    memcpy(expected + 16, LREXOS_VERSION, strlen(LREXOS_VERSION));
    memcpy(expected + 32, "test", 4);
    CHECK(memcmp(K_APP_PTR(0x9FD0), expected, sizeof expected) == 0);
    /* machine は 15 文字で切る */
    bios_test_set_machine("abcdefghijklmnopqrstuvwxyz");
    fill(0x9FD0, 0xAA, LRX_UTSNAME_SIZE);
    CHECK_INT(sys(LRX_SYS_UNAME, 0x9FD0, 0, 0), 0);
    memset(expected + 32, 0, 16);
    memcpy(expected + 32, "abcdefghijklmno", 15);
    CHECK(memcmp(K_APP_PTR(0x9FD0), expected, sizeof expected) == 0);
    bios_test_set_machine("abcdefghijklmno");
    fill(0x9FD0, 0xAA, LRX_UTSNAME_SIZE);
    CHECK_INT(sys(LRX_SYS_UNAME, 0x9FD0, 0, 0), 0);
    CHECK(memcmp(K_APP_PTR(0x9FD0), expected, sizeof expected) == 0);
}

/* ---- システムコールが、パスと結果の場所をそのまま k_* に渡す（9 章）---- */

TEST(reaches_the_kernel)
{
    start();
    poke_text(TEXT, "/d");
    CHECK_INT(sys(LRX_SYS_MKDIR, TEXT, 0, 0), 0);
    CHECK_INT(bios_test_fs_type("/d"), BIOS_TYPE_DIR);
    poke_text(TEXT, "/d/f");
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_WRITE | O_CREATE, 0), 3);
    poke(0x0500, "hello", 5);
    CHECK_INT(sys(LRX_SYS_WRITE, 3, 0x0500, 5), 5);
    CHECK_INT(sys(LRX_SYS_CLOSE, 3, 0, 0), 0);
    CHECK_INT(sys(LRX_SYS_STAT, TEXT, RESULT, 0), 0);
    CHECK_MEMORY(RESULT, "\x01\x05\x00\x00\x00"); /* 種類 1（ファイル）と大きさ 5（2.3 の並び） */
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_READ, 0), 3);
    fill(0x0600, 0, 8);
    CHECK_INT(sys(LRX_SYS_READ, 3, 0x0600, 8), 5);
    CHECK_MEMORY(0x0600, "hello\0\0\0");
    CHECK_INT(sys(LRX_SYS_CLOSE, 3, 0, 0), 0);
    /* 相対パスは、カレントディレクトリから */
    strcpy(path_cwd, "/d");
    poke_text(TEXT, ".");
    CHECK_INT(sys(LRX_SYS_OPENDIR, TEXT, 0, 0), 3);
    CHECK_INT(sys(LRX_SYS_READDIR, 3, RESULT, 0), 1);
    CHECK_MEMORY(RESULT, "\x01\x05\x00\x00\x00" "f\0");
    CHECK_INT(sys(LRX_SYS_READDIR, 3, RESULT, 0), 0);
    CHECK_INT(sys(LRX_SYS_CLOSEDIR, 3, 0, 0), 0);
    poke_text(TEXT, "f");
    CHECK_INT(sys(LRX_SYS_UNLINK, TEXT, 0, 0), 0);
    CHECK_INT(sys(LRX_SYS_STAT, TEXT, RESULT, 0), -ENOENT);
    CHECK_INT(bios_test_fs_open_handles(), 0);
    /* tty への write */
    poke(0x0500, "hi\n", 3);
    CHECK_INT(sys(LRX_SYS_WRITE, 1, 0x0500, 3), 3);
    CHECK_OUTPUT("hi\r\n");
}

/* ---- 引数は、すべて読んでから始める（AB-03）---- */

TEST(block_overlaps_the_result)
{
    start();
    bios_test_fs_put("/f", "ABCDEFGHIJ", 10);
    poke_text(TEXT, "/f");
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_READ, 0), 3);
    /* read のバッファが、ブロックそのもの */
    block_at(BLOCK, LRX_SYS_READ, 3, BLOCK, 7);
    CHECK_INT(syscall_dispatch(BLOCK), 7);
    CHECK_MEMORY(BLOCK, "ABCDEFG");
    /* バッファが、ブロックの後ろ半分に重なる（a2 の場所が先に書き換わる） */
    block_at(BLOCK, LRX_SYS_READ, 3, BLOCK + 3, 3);
    CHECK_INT(syscall_dispatch(BLOCK), 3);
    CHECK_MEMORY(BLOCK + 3, "HIJ");
    /* stat の結果（奇数の番地）が、ブロックの a1・a2 に重なる */
    poke_text(BLOCK + 16, "/f");
    block_at(BLOCK, LRX_SYS_STAT, BLOCK + 16, BLOCK + 3, 0);
    CHECK_INT(syscall_dispatch(BLOCK), 0);
    CHECK_MEMORY(BLOCK + 3, "\x01\x0A\x00\x00\x00");
}

/*
 * ---- 結果は 2.3 の並びで、検査した範囲の中だけに、1 バイトずつ書く（AD-27。Codex のレビュー L1-M01）----
 * ホストの構造体（8 B・72 B、4 B の整列）の並びでは書かない。奇数の番地と、領域の終わりちょうども通る。
 * app_area は 0x9FFF でちょうど終わるので、外に書けば ASan が見つける。
 */
TEST(results_in_abi_layout)
{
    static char    name[LRX_NAME_MAX + 1];
    static uint8_t big[BIOS_TEST_FS_FILE_MAX]; /* 大きさの 4 バイトの、下の 3 つがどれも 0 でない */
    start();
    /* stat: 大きさの 4 バイトの順（66,112 = 0x00010240）、奇数の番地、後ろの 3 バイトは変えない */
    bios_test_fs_put("/big", big, sizeof big);
    poke_text(TEXT, "/big");
    fill(0x0601, 0xAA, 8);
    CHECK_INT(sys(LRX_SYS_STAT, TEXT, 0x0601, 0), 0);
    CHECK_MEMORY(0x0601, "\x01\x40\x02\x01\x00\xAA\xAA\xAA");
    /* ルート（カーネルが答える）と、領域の終わりちょうど */
    poke_text(TEXT, "/");
    fill(0x9FFB, 0xAA, 5);
    CHECK_INT(sys(LRX_SYS_STAT, TEXT, 0x9FFB, 0), 0);
    CHECK_MEMORY(0x9FFB, "\x02\x00\x00\x00\x00");
    /* 失敗したときは、結果の範囲を変えない */
    poke_text(TEXT, "/none");
    fill(0x0601, 0xAA, 8);
    CHECK_INT(sys(LRX_SYS_STAT, TEXT, 0x0601, 0), -ENOENT);
    CHECK_MEMORY(0x0601, "\xAA\xAA\xAA\xAA\xAA\xAA\xAA\xAA");
    /* readdir: 63 バイトの名前を、領域の終わりちょうど（0x9FBB〜0x9FFF。奇数の番地）に */
    memset(name, 'n', LRX_NAME_MAX);
    name[LRX_NAME_MAX] = '\0';
    bios_test_fs_mkdir("/d");
    {
        char path[3 + LRX_NAME_MAX + 1] = "/d/";
        memcpy(path + 3, name, LRX_NAME_MAX + 1);
        bios_test_fs_put(path, "xyz", 3);
    }
    poke_text(TEXT, "/d");
    CHECK_INT(sys(LRX_SYS_OPENDIR, TEXT, 0, 0), 3);
    fill(0x9FBB, 0xAA, LRX_DIRENT_SIZE);
    CHECK_INT(sys(LRX_SYS_READDIR, 3, 0x9FBB, 0), 1);
    CHECK_MEMORY(0x9FBB, "\x01\x03\x00\x00\x00");
    CHECK(memcmp(K_APP_PTR(0x9FC0), name, LRX_NAME_MAX) == 0);
    CHECK_INT(*K_APP_PTR(0x9FFF), 0);
    /* 一覧の終わり（0）では、結果の範囲の 69 バイトのどれも変えない（作業の場所に残った前の結果も写さない。
       syscall.md の 3.10。Phase 3 の再レビュー M1-m01） */
    fill_pattern(0x9FBB, LRX_DIRENT_SIZE);
    CHECK_INT(sys(LRX_SYS_READDIR, 3, 0x9FBB, 0), 0);
    CHECK(unchanged(0x9FBB, LRX_DIRENT_SIZE));
    CHECK_INT(sys(LRX_SYS_CLOSEDIR, 3, 0, 0), 0);
    /* 失敗（FD の誤り、HostFS の誤り）でも、どれも変えない */
    fill_pattern(0x9FBB, LRX_DIRENT_SIZE);
    CHECK_INT(sys(LRX_SYS_READDIR, 99, 0x9FBB, 0), -EBADF);
    CHECK(unchanged(0x9FBB, LRX_DIRENT_SIZE));
    poke_text(TEXT, "/d");
    CHECK_INT(sys(LRX_SYS_OPENDIR, TEXT, 0, 0), 3);
    CHECK_INT(sys(LRX_SYS_READDIR, 3, 0x0701, 0), 1); /* 作業の場所に、前の結果を残す */
    bios_test_fs_inject(BIOS_TEST_FS_READDIR, 0, -EIO);
    CHECK_INT(sys(LRX_SYS_READDIR, 3, 0x9FBB, 0), -EIO);
    CHECK(unchanged(0x9FBB, LRX_DIRENT_SIZE));
    CHECK_INT(sys(LRX_SYS_CLOSEDIR, 3, 0, 0), 0);
    /* 短い名前: NUL の後ろは書かない（BIOS と同じ） */
    poke_text(TEXT, "/");
    CHECK_INT(sys(LRX_SYS_OPENDIR, TEXT, 0, 0), 3);
    fill(0x0701, 0xAA, LRX_DIRENT_SIZE);
    CHECK_INT(sys(LRX_SYS_READDIR, 3, 0x0701, 0), 1);
    CHECK_MEMORY(0x0701, "\x01\x40\x02\x01\x00" "big\0\xAA");
    CHECK_INT(sys(LRX_SYS_CLOSEDIR, 3, 0, 0), 0);
    /* uname: 奇数の番地と、領域の終わりの 1 つ手前まで */
    fill(0x9FCF, 0xAA, LRX_UTSNAME_SIZE + 1);
    CHECK_INT(sys(LRX_SYS_UNAME, 0x9FCF, 0, 0), 0);
    CHECK_MEMORY(0x9FCF, "LrexOS\0");
    CHECK_INT(*K_APP_PTR(0x9FFF), 0xAA);
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

/*
 * どのシステムコールも、アプリの領域のうち、結果の範囲のほかを変えない（3 章）。結果を返さない close・unlink・mkdir・
 * opendir・closedir・open・write では、アプリの領域の全体が変わらない。
 */
static int16_t sys_writing(uint8_t number, uint16_t a0, uint16_t a1, uint16_t a2, uint16_t from, size_t length)
{
    static uint8_t before[K_APP_END - K_APP_START];
    int16_t        result;

    block_at(BLOCK, number, a0, a1, a2);
    memcpy(before, app_area, sizeof before);
    result = syscall_dispatch(BLOCK);
    if (length != 0) {
        memcpy(before + (from - K_APP_START), K_APP_PTR(from), length); /* 結果の範囲は、比べない */
    }
    CHECK(memcmp(before, app_area, sizeof before) == 0);
    return result;
}

TEST(only_the_result_range_is_written)
{
    const uint16_t out = 0x0701;

    start();
    fill_pattern(K_APP_START, K_APP_END - K_APP_START);
    poke_text(TEXT, "/d");
    CHECK_INT(sys_writing(LRX_SYS_MKDIR, TEXT, 0, 0, 0, 0), 0);
    CHECK_INT(sys_writing(LRX_SYS_OPENDIR, TEXT, 0, 0, 0, 0), 3);
    CHECK_INT(sys_writing(LRX_SYS_READDIR, 3, out, 0, 0, 0), 0);
    CHECK_INT(sys_writing(LRX_SYS_CLOSEDIR, 3, 0, 0, 0, 0), 0);
    poke_text(TEXT, "/d/f");
    CHECK_INT(sys_writing(LRX_SYS_OPEN, TEXT, O_WRITE | O_CREATE, 0, 0, 0), 3);
    CHECK_INT(sys_writing(LRX_SYS_WRITE, 3, out, 9, 0, 0), 9);
    CHECK_INT(sys_writing(LRX_SYS_CLOSE, 3, 0, 0, 0, 0), 0);
    CHECK_INT(sys_writing(LRX_SYS_STAT, TEXT, out, 0, out, 5), 0);
    CHECK_INT(sys_writing(LRX_SYS_OPEN, TEXT, O_READ, 0, 0, 0), 3);
    CHECK_INT(sys_writing(LRX_SYS_READ, 3, out, 20, out, 9), 9);
    CHECK_INT(sys_writing(LRX_SYS_CLOSE, 3, 0, 0, 0, 0), 0);
    poke_text(TEXT, "/d");
    CHECK_INT(sys_writing(LRX_SYS_OPENDIR, TEXT, 0, 0, 0, 0), 3);
    CHECK_INT(sys_writing(LRX_SYS_READDIR, 3, out, 0, out, 5 + 2), 1); /* 名前 "f" と NUL まで */
    CHECK_INT(sys_writing(LRX_SYS_CLOSEDIR, 3, 0, 0, 0, 0), 0);
    poke_text(TEXT, "/d/f");
    CHECK_INT(sys_writing(LRX_SYS_UNLINK, TEXT, 0, 0, 0, 0), 0);
    CHECK_INT(sys_writing(LRX_SYS_UNAME, out, 0, 0, out, LRX_UTSNAME_SIZE), 0);
}

/* ---- 終わり方（3.1、SC-05、abi-z80.md の 4.2）---- */

TEST(exit_codes)
{
    start();
    CHECK_INT(run_call(LRX_SYS_EXIT, 0, 0, 0, 99), 0);
    CHECK(!app_after); /* exit は戻らない */
    CHECK_INT(run_call(LRX_SYS_EXIT, 7, 0, 0, 99), 7);
    CHECK_INT(run_call(LRX_SYS_EXIT, 256, 0, 0, 99), 0);
    CHECK_INT(run_call(LRX_SYS_EXIT, 0xFFFF, 0, 0, 99), 255); /* exit(-1) */
    CHECK_INT(run_call(LRX_SYS_EXIT, 0x1234, 0xFFFF, 0xFFFF, 99), 0x34);
    CHECK(!bios_test_program_running());
    /* main の戻り値（DE）の下位 8 ビット */
    CHECK_INT(run_call(LRX_SYS_CLOSE, 99, 0, 0, 0x1234), 0x34);
    CHECK(app_after);
    CHECK_INT(app_result, -EBADF);
    CHECK_INT(run_call(LRX_SYS_CLOSE, 99, 0, 0, 0x00FF), 255);
    CHECK_INT(run_call(LRX_SYS_CLOSE, 99, 0, 0, 0x0100), 0);
    CHECK_INT(bios_test_program()->calls, 8);
    CHECK_INT(bios_test_output_length(), 0);
}

/* ---- Ctrl-C（6 章、SC-16）---- */

TEST(break_at_the_entry)
{
    start();
    /* Break が来ていると、呼ばれたシステムコールは実行せず、^C を出して -EINTR で終える */
    break_now();
    poke(0x0500, "x", 1);
    CHECK_INT(run_call(LRX_SYS_WRITE, 1, 0x0500, 1, 99), -EINTR);
    CHECK(!app_after);
    CHECK_OUTPUT("^C\r\n");
    CHECK(!bios_test_break_flag());
    CHECK_INT(bios_test_cancel_count(), 1);
    /* exit でも、終了コードではなく -EINTR */
    bios_test_clear_output();
    break_now();
    CHECK_INT(run_call(LRX_SYS_EXIT, 7, 0, 0, 99), -EINTR);
    CHECK_OUTPUT("^C\r\n");
    /* Break は、ブロックの範囲の検査と番号の検査より先 */
    bios_test_clear_output();
    break_now();
    CHECK_INT(run_call(0, 0, 0, 0, 99), -EINTR);
    CHECK_OUTPUT("^C\r\n");
    /* Break が無ければ、そのまま動く */
    bios_test_clear_output();
    CHECK_INT(run_call(LRX_SYS_WRITE, 1, 0x0500, 1, 3), 3);
    CHECK_INT(app_result, 1);
    CHECK_OUTPUT("x");
    CHECK_INT(bios_test_cancel_count(), 2 + 1);
}

/* 受信の文字が、Break の時に捨てられる */
TEST(break_discards_input)
{
    start();
    bios_test_input_with_break("abc", 3);
    CHECK_INT(bios_console_rx_ready(), 1); /* 文字と Break が届いた */
    CHECK_INT(run_call(LRX_SYS_CLOSE, 99, 0, 0, 99), -EINTR);
    CHECK_INT(bios_test_unread(), 0);
    CHECK_OUTPUT("^C\r\n");
}

/* tty の入力待ちの Break: tty が後始末をし、syscall_dispatch は ^C を出し直さずに終える */
TEST(break_while_reading)
{
    start();
    bios_test_type("ab");
    bios_test_break(0); /* 入力待ちの間に届く */
    CHECK_INT(run_call(LRX_SYS_READ, 0, 0x0500, 10, 99), -EINTR);
    CHECK(!app_after);
    CHECK_OUTPUT("ab^C\r\n");
    CHECK_INT(bios_test_cancel_count(), 1);
    CHECK(!bios_test_break_flag());
    /* その後のシステムコールは、ふつうに動く */
    bios_test_clear_output();
    bios_test_type("x\r");
    CHECK_INT(run_call(LRX_SYS_READ, 0, 0x0500, 10, 5), 5);
    CHECK_INT(app_result, 2);
    CHECK_MEMORY(0x0500, "x\n");
    CHECK_OUTPUT("x\r\n");
}

/* ---- パイプの一時ファイルを、アプリから守る（SC-29。要件 SH-07、AD-23）---- */

/* path の中身が expected（長さは strlen）なら 1 */
static int file_is(const char *path, const char *expected)
{
    size_t               length = 0;
    const unsigned char *data = bios_test_fs_get(path, &length);
    return data != NULL && length == strlen(expected) && memcmp(data, expected, length) == 0;
}

/* /tmp に .pipe0（"abc"）・.pipe1（空）・.pipe2（"u"）を置き、0 と 1 に印を立てる */
static void prepare_marks(void)
{
    start();
    bios_test_fs_mkdir("/tmp");
    bios_test_fs_put("/tmp/.pipe0", "abc", 3);
    bios_test_fs_put("/tmp/.pipe1", "", 0);
    bios_test_fs_put("/tmp/.pipe2", "u", 1);
    k_pipe_mark(0);
    k_pipe_mark(1);
}

/* 印をすべて消す（印は変数の領域にあり、ホストのテストでは、テストの間で 0 に戻らない） */
static void clear_marks(void)
{
    uint8_t number;
    for (number = 0; number < K_PIPE_COUNT; number++) {
        k_pipe_unmark(number);
    }
}

TEST(pipe_files_are_guarded_from_apps)
{
    /* 印の立ったパスへの O_WRITE の open と unlink は EBUSY で、HostFS に何も送らない。中身も名前も変わらない */
    static const uint16_t writes[] = {
        O_WRITE, O_WRITE | O_TRUNC, O_WRITE | O_APPEND, O_READ | O_WRITE, O_WRITE | O_CREATE,
        O_WRITE | O_CREATE | O_TRUNC,
    };
    static const char *const names[] = {
        "/tmp/.pipe0", "/tmp//.pipe0", "/tmp/./.pipe1", "/home/../tmp/.pipe0", "//tmp/.pipe1",
    };
    size_t name;
    size_t flags;
    int    calls;
    prepare_marks();
    calls = bios_test_fs_total_calls();
    for (name = 0; name < sizeof names / sizeof names[0]; name++) {
        poke_text(TEXT, names[name]);
        for (flags = 0; flags < sizeof writes / sizeof writes[0]; flags++) {
            CHECK_INT(sys(LRX_SYS_OPEN, TEXT, writes[flags], 0), -EBUSY);
        }
        CHECK_INT(sys(LRX_SYS_UNLINK, TEXT, 0, 0), -EBUSY);
    }
    /* 相対パス（カレントディレクトリが /tmp） */
    strcpy(path_cwd, "/tmp");
    poke_text(TEXT, "./.pipe0");
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_WRITE | O_TRUNC, 0), -EBUSY);
    poke_text(TEXT, ".pipe1");
    CHECK_INT(sys(LRX_SYS_UNLINK, TEXT, 0, 0), -EBUSY);
    strcpy(path_cwd, "/");
    CHECK_INT(bios_test_fs_total_calls(), calls);
    CHECK(file_is("/tmp/.pipe0", "abc"));
    CHECK(file_is("/tmp/.pipe1", ""));
    CHECK_INT(bios_test_fs_open_handles(), 0);
    clear_marks();
}

TEST(pipe_files_can_be_read)
{
    /* 読むだけの open は、SC-29 では断らない（HostFS の OPEN に進み、要件 FS-09 に従う） */
    uint8_t buf[4];
    prepare_marks();
    poke_text(TEXT, "/tmp/.pipe0");
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_READ, 0), 3);
    CHECK_INT(k_read(3, buf, sizeof buf), 3);
    CHECK_BYTES(buf, 3, "abc");
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_READ, 0), 4);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_OPEN), 2);
    CHECK_INT(sys(LRX_SYS_CLOSE, 3, 0, 0), 0);
    CHECK_INT(sys(LRX_SYS_CLOSE, 4, 0, 0), 0);
    /* 書き手がいる間は、ほかのファイルと同じ EBUSY（FS-09。シェルの k_open で書き手を作る） */
    CHECK_INT(k_open("/tmp/.pipe1", O_WRITE), 3);
    poke_text(TEXT, "/tmp/.pipe1");
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_READ, 0), -EBUSY);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_OPEN), 4);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_READ, 0), 3);
    CHECK_INT(k_close(3), 0);
    clear_marks();
}

TEST(only_marked_names_are_guarded)
{
    /* 印の無い番号と、K_PIPE_PREFIX と 1 文字の番号に当たらない名前は、ほかのファイルと同じ */
    static const char *const others[] = {
        "/tmp/.pipe", "/tmp/.pipe00", "/tmp/.pipe0x", "/tmp/.pipe:", "/tmp/.Pipe0", "/tmp/pipe0", "/.pipe0",
        "/tmp/.pipe0.txt",
    };
    size_t index;
    prepare_marks();
    poke_text(TEXT, "/tmp/.pipe2");
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_WRITE | O_TRUNC, 0), 3);
    CHECK_INT(sys(LRX_SYS_CLOSE, 3, 0, 0), 0);
    CHECK(file_is("/tmp/.pipe2", ""));
    CHECK_INT(sys(LRX_SYS_UNLINK, TEXT, 0, 0), 0);
    CHECK_INT(bios_test_fs_type("/tmp/.pipe2"), 0);
    for (index = 0; index < sizeof others / sizeof others[0]; index++) {
        poke_text(TEXT, others[index]);
        CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_WRITE | O_CREATE, 0), 3);
        CHECK_INT(sys(LRX_SYS_CLOSE, 3, 0, 0), 0);
        CHECK_INT(sys(LRX_SYS_UNLINK, TEXT, 0, 0), 0);
    }
    /* 印のあるファイルの下の名前は、HostFS の答え（.pipe1 はファイル） */
    poke_text(TEXT, "/tmp/.pipe1/x");
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_WRITE | O_CREATE, 0), -ENOTDIR);
    CHECK_INT(sys(LRX_SYS_UNLINK, TEXT, 0, 0), -ENOTDIR);
    /* 印を消せば、同じ名前を書けて、消せる */
    k_pipe_unmark(0);
    poke_text(TEXT, "/tmp/.pipe0");
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_WRITE | O_APPEND, 0), 3);
    CHECK_INT(sys(LRX_SYS_CLOSE, 3, 0, 0), 0);
    CHECK_INT(sys(LRX_SYS_UNLINK, TEXT, 0, 0), 0);
    poke_text(TEXT, "/tmp/.pipe1");
    CHECK_INT(sys(LRX_SYS_UNLINK, TEXT, 0, 0), -EBUSY); /* 1 の印は残っている */
    /* 印を立て直せば、また守る（ファイルが無くても EBUSY。HostFS に送らない） */
    k_pipe_mark(0);
    poke_text(TEXT, "/tmp/.pipe0");
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_WRITE | O_CREATE, 0), -EBUSY);
    CHECK_INT(sys(LRX_SYS_UNLINK, TEXT, 0, 0), -EBUSY);
    CHECK_INT(bios_test_fs_type("/tmp/.pipe0"), 0);
    k_pipe_mark(9);
    poke_text(TEXT, "/tmp/.pipe9");
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_WRITE | O_CREATE, 0), -EBUSY);
    clear_marks();
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_WRITE | O_CREATE, 0), 3);
    CHECK_INT(sys(LRX_SYS_CLOSE, 3, 0, 0), 0);
}

TEST(kernel_calls_are_not_guarded)
{
    /* シェル・組み込みコマンド・ローダーが呼ぶ k_open・k_unlink は、SC-29 に当たらない（9 章） */
    prepare_marks();
    CHECK_INT(k_open("/tmp/.pipe0", O_WRITE | O_TRUNC), 3);
    CHECK_INT(k_close(3), 0);
    CHECK(file_is("/tmp/.pipe0", ""));
    CHECK_INT(k_unlink("/tmp/.pipe1"), 0);
    CHECK_INT(bios_test_fs_type("/tmp/.pipe1"), 0);
    CHECK_INT(k_open("/tmp/.pipe1", O_WRITE | O_CREATE), 3);
    CHECK_INT(k_close(3), 0);
    clear_marks();
}

TEST(pipe_guard_comes_after_the_earlier_rows)
{
    /* 3.2 の表の順: フラグの誤り（EINVAL）と FD の空き（EMFILE）は、SC-29 の行より先。パスの誤りも先 */
    uint16_t fd;
    char     long_name[130];
    prepare_marks();
    poke_text(TEXT, "/tmp/.pipe0");
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, 0xFF, 0), -EINVAL);
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_READ | O_TRUNC, 0), -EINVAL);
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, 0, 0), -EINVAL);
    for (fd = 3; fd < LRX_FD_MAX; fd++) {
        CHECK_INT(k_open("/dev/null", O_READ), (int16_t)fd);
    }
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_WRITE, 0), -EMFILE);
    for (fd = 3; fd < LRX_FD_MAX; fd++) {
        CHECK_INT(k_close(fd), 0);
    }
    memset(long_name, 'a', sizeof long_name - 1);
    memcpy(long_name, "/tmp/.pipe0/", 12);
    long_name[sizeof long_name - 1] = '\0';
    poke_text(TEXT, long_name);
    CHECK_INT(sys(LRX_SYS_OPEN, TEXT, O_WRITE, 0), -ENAMETOOLONG);
    CHECK_INT(sys(LRX_SYS_UNLINK, TEXT, 0, 0), -ENAMETOOLONG);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_OPEN), 0);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_UNLINK), 0);
    clear_marks();
}

int main(void)
{
    RUN(numbers);
    RUN(block_range);
    RUN(order);
    RUN(ranges);
    RUN(paths);
    RUN(result_ranges);
    RUN(uname);
    RUN(reaches_the_kernel);
    RUN(block_overlaps_the_result);
    RUN(results_in_abi_layout);
    RUN(only_the_result_range_is_written);
    RUN(exit_codes);
    RUN(break_at_the_entry);
    RUN(break_discards_input);
    RUN(break_while_reading);
    RUN(pipe_files_are_guarded_from_apps);
    RUN(pipe_files_can_be_read);
    RUN(only_marked_names_are_guarded);
    RUN(kernel_calls_are_not_guarded);
    RUN(pipe_guard_comes_after_the_earlier_rows);
    return test_finish("test_syscall");
}
