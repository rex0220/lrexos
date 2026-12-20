/* SPDX-License-Identifier: MIT */
/*
 * 外部プログラムの実行（kernel/program.c の program_run）と、コマンドの前後の控えと後始末（kernel/fd.c の
 * k_fd_save・command_cleanup）と、FD の項目を移す API（k_fd_take・k_fd_put）と、保留の項目を閉じる k_fd_drop のテスト。テスト用の BIOS の FS・app_area・program_start の代わりを使う。
 * レジスタ・スタック・32,767 バイトを超える読み込みは、Z80 の実行テスト（tests/z80/program.test.ts）が確かめる。
 *
 * docs/executable-format.md の 2 章・3 章・4 章（順 1〜18、EF-02〜EF-04、EF-06、EF-11、EF-12）・5 章（EF-09）・
 * 8 章の「ヘッダの検査」「検査の順」「壊さないこと」「引数」「繰り返し」。docs/architecture.md の AD-06、AD-27、AD-31、
 * AD-32。
 * docs/syscall.md の SC-14、SC-17、4.3・4.4（デバイスの状態。AD-32）。要件 EXE-02〜EXE-06、DEV-02、DEV-03、ERR-05、MEM-05、
 * TST-01。
 */
#include <lrexos/errno.h>
#include <lrexos/lrx.h>
#include <lrexos/types.h>

#include "../../kernel/kernel.h"
#include "bios_test.h"
#include "test.h"

/* ---- 道具 ---- */

#define GUARD 0xEEu

/* ヘッダの値（テストが 1 つずつ変える） */
typedef struct {
    uint8_t  bytes[LRX_HEADER_SIZE]; /* 位置 0〜7 と 18〜31 はここから。8〜17 は下の値で上書きする */
    uint16_t load;
    uint16_t entry;
    uint16_t image_size;
    uint16_t bss_size;
    uint16_t stack_size;
} header_t;

static unsigned char file[BIOS_TEST_FS_FILE_MAX];

static void put16(unsigned char *at, uint16_t value)
{
    at[0] = (unsigned char)value;
    at[1] = (unsigned char)(value >> 8);
}

/* 正しいヘッダ（イメージ 16 バイト、BSS 8 バイト、スタック 64 バイト、入口は 0x0102） */
static header_t good_header(void)
{
    header_t header;
    memset(&header, 0, sizeof header);
    header.bytes[0] = LRX_MAGIC_0;
    header.bytes[1] = LRX_MAGIC_1;
    header.bytes[2] = LRX_MAGIC_2;
    header.bytes[3] = LRX_MAGIC_3;
    header.bytes[LRX_OFF_FORMAT] = LRX_FORMAT;
    header.bytes[LRX_OFF_ARCH] = LRX_ARCH_Z80;
    header.bytes[LRX_OFF_ABI] = LRX_ABI;
    header.load = LRX_LOAD;
    header.entry = LRX_LOAD + 2u;
    header.image_size = 16;
    header.bss_size = 8;
    header.stack_size = LRX_STACK_MIN;
    return header;
}

/* イメージの i バイト目の値 */
static unsigned char image_byte(size_t index)
{
    return (unsigned char)(index * 7u + 1u);
}

/* path に、header とイメージを置く。イメージの長さは file_image（image_size と違ってよい）。 */
static void put_lrx_sized(const char *path, const header_t *header, size_t file_image)
{
    size_t index;
    memcpy(file, header->bytes, LRX_HEADER_SIZE);
    put16(file + LRX_OFF_LOAD, header->load);
    put16(file + LRX_OFF_ENTRY, header->entry);
    put16(file + LRX_OFF_IMAGE_SIZE, header->image_size);
    put16(file + LRX_OFF_BSS_SIZE, header->bss_size);
    put16(file + LRX_OFF_STACK_SIZE, header->stack_size);
    for (index = 0; index < file_image; index++) {
        file[LRX_HEADER_SIZE + index] = image_byte(index);
    }
    bios_test_fs_put(path, file, LRX_HEADER_SIZE + file_image);
}

static void put_lrx(const char *path, const header_t *header)
{
    put_lrx_sized(path, header, header->image_size);
}

/* ---- アプリの代わり ---- */

static uint16_t app_return;
static int      app_calls;
static uint16_t app_argc;
static uint16_t app_argv;
static int      app_free_fd; /* アプリが動いている間の、空いている最小の FD（読み込みの FD が閉じたか） */

static uint16_t app_main(uint16_t argc, uint16_t argv)
{
    int16_t fd;
    app_calls++;
    app_argc = argc;
    app_argv = argv;
    fd = k_open("/dev/null", O_READ);
    app_free_fd = fd;
    if (fd >= 0) {
        (void)k_close((uint16_t)fd);
    }
    return app_return;
}

/* テストの初め: テスト用の BIOS を空にし、HostFS に接続して、/bin を作る。アプリの領域を GUARD で埋める。 */
static void start(void)
{
    bios_test_reset();
    bios_test_set_storage(0, 1);
    bios_test_fs_mkdir("/bin");
    tty_init();
    k_fd_init();
    memset(app_area, GUARD, K_APP_END - K_APP_START);
    bios_test_set_app(app_main);
    app_return = 0;
    app_calls = 0;
    app_free_fd = -1;
}

static char *args_x[] = {"x", NULL};

/* /bin/x を、引数 "x" で実行する */
static int16_t run_x(void)
{
    return program_run("/bin/x", 1, args_x);
}

/* アプリの領域を、番地のまま比べる（expected は文字列の定数。途中に NUL があってよい） */
#define CHECK_MEMORY_BYTES(address, expected) CHECK_BYTES(K_APP_PTR(address), sizeof(expected) - 1, expected)

/* アプリの領域の 2 バイト */
static uint16_t peek16(uint16_t address)
{
    const uint8_t *at = K_APP_PTR(address);
    return (uint16_t)(at[0] | (at[1] << 8));
}

/* アプリの領域が、すべて GUARD のままか */
static int app_area_untouched(void)
{
    size_t index;
    for (index = 0; index < K_APP_END - K_APP_START; index++) {
        if (app_area[index] != GUARD) {
            return 0;
        }
    }
    return 1;
}

/* 断られた後: アプリは動かず、アプリの領域は変わらず、FD もハンドルも残らない */
#define CHECK_REJECTED(call, error)                         \
    do {                                                    \
        CHECK_INT(call, error);                             \
        CHECK_INT(app_calls, 0);                            \
        CHECK(app_area_untouched());                        \
        CHECK_INT(bios_test_fs_open_handles(), 0);          \
        CHECK_INT(k_open("/dev/null", O_READ), 3);          \
        CHECK_INT(k_close(3), 0);                           \
    } while (0)

/* ---- 読み込みと起動（5 章。要件 EXE-04）---- */

TEST(loads_and_starts)
{
    header_t header = good_header();
    size_t   index;
    int      image_ok = 1;

    start();
    put_lrx("/bin/x", &header);
    app_return = 0x1234;
    CHECK_INT(run_x(), 0x34); /* main の戻り値の下位 8 ビット */
    CHECK_INT(app_calls, 1);
    CHECK_INT(app_argc, 1);
    CHECK_INT(app_argv, K_APP_ARGS);
    CHECK_INT(bios_test_program()->entry, 0x0102);
    CHECK_INT(bios_test_program()->sp, 0x9F00);
    CHECK_INT(bios_test_program()->argc, 1);
    CHECK_INT(bios_test_program()->argv, 0x9F00);
    /* イメージ、BSS（0 で埋まる）、その後ろ（触らない） */
    for (index = 0; index < 16; index++) {
        image_ok &= app_area[index] == image_byte(index);
    }
    CHECK(image_ok);
    CHECK_MEMORY_BYTES(0x0110, "\0\0\0\0\0\0\0\0\xEE");
    /* 読み込みの FD は、アプリが動く前に閉じた。HostFS のハンドルも残らない */
    CHECK_INT(app_free_fd, 3);
    CHECK_INT(bios_test_fs_open_handles(), 0);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_OPEN), 1);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_STAT), 2); /* 開く前と、開いた後（EF-11） */
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 1);
}

TEST(bss_of_zero_bytes_and_repeated_runs)
{
    header_t header = good_header();
    start();
    header.bss_size = 0;
    put_lrx("/bin/x", &header);
    CHECK_INT(run_x(), 0);
    CHECK_INT(app_area[16], GUARD); /* BSS が無ければ、イメージの直後は触らない */
    /* 前の実行で書き換えたイメージと BSS は、次の実行に残らない */
    header.bss_size = 8;
    put_lrx("/bin/x", &header);
    CHECK_INT(run_x(), 0);
    memset(app_area, 0x55, 16 + 8);
    CHECK_INT(run_x(), 0);
    CHECK_INT(app_area[0], image_byte(0));
    CHECK_INT(app_area[15], image_byte(15));
    CHECK_MEMORY_BYTES(0x0110, "\0\0\0\0\0\0\0\0");
    CHECK_INT(app_calls, 3);
}

TEST(short_reads_are_repeated)
{
    header_t header = good_header();
    start();
    header.image_size = 1000;
    header.entry = LRX_LOAD;
    put_lrx("/bin/x", &header);
    bios_test_fs_set_chunk(7); /* BIOS の 1 回の読みが 7 バイトまで */
    CHECK_INT(run_x(), 0);
    CHECK_INT(app_area[0], image_byte(0));
    CHECK_INT(app_area[999], image_byte(999));
    CHECK_INT(app_area[1000], 0); /* BSS */
    CHECK_INT(app_calls, 1);
}

TEST(arguments)
{
    /* EF-09: 0x9F00 から argv の配列（argc + 1 個。最後は 0）、その直後に文字列 */
    static char *args[] = {"x", "", "a b", NULL};
    header_t     header = good_header();
    start();
    put_lrx("/bin/x", &header);
    CHECK_INT(program_run("/bin/x", 3, args), 0);
    CHECK_INT(app_argc, 3);
    CHECK_INT(peek16(0x9F00), 0x9F08);
    CHECK_INT(peek16(0x9F02), 0x9F0A);
    CHECK_INT(peek16(0x9F04), 0x9F0B);
    CHECK_INT(peek16(0x9F06), 0x0000);
    CHECK_MEMORY_BYTES(0x9F08, "x\0\0a b\0\xEE");
}

TEST(sixteen_arguments_and_256_bytes)
{
    static char  text[300];
    static char *args[K_ARG_MAX + 2];
    header_t     header = good_header();
    int          index;

    start();
    put_lrx("/bin/x", &header);
    /* 16 個（配列 34 バイト）。最後の文字列が 0x9FFF で終わる大きさ: 文字列の合計は 222 バイト */
    memset(text, 'a', sizeof text - 1);
    for (index = 0; index < K_ARG_MAX; index++) {
        args[index] = text + sizeof text - 1 - 13; /* 13 文字と NUL で 14 バイト */
    }
    args[K_ARG_MAX - 1] = text + sizeof text - 1 - 11; /* 15 × 14 + 12 = 222 */
    args[K_ARG_MAX] = NULL;
    CHECK_INT(program_run("/bin/x", K_ARG_MAX, args), 0);
    CHECK_INT(app_argc, K_ARG_MAX);
    CHECK_INT(peek16(0x9F00), 0x9F22);
    CHECK_INT(peek16(0x9F00 + 2 * K_ARG_MAX), 0x0000);
    CHECK_INT(peek16(0x9F00 + 2 * (K_ARG_MAX - 1)), 0x9FF4);
    CHECK_INT(app_area[0x9FFF - K_APP_START], 0);
    CHECK_INT(app_area[0x9FFE - K_APP_START], 'a');
    /* 1 バイト超えると EINVAL（何も読まず、何も書かない） */
    args[K_ARG_MAX - 1] = text + sizeof text - 1 - 12;
    start();
    put_lrx("/bin/x", &header);
    CHECK_REJECTED(program_run("/bin/x", K_ARG_MAX, args), -EINVAL);
    CHECK_INT(bios_test_fs_total_calls(), 0);
}

/*
 * 長さの和が 16 ビットで一周する引数（配列 4 B と、65,531 文字と NUL で、ちょうど 65,536）も EINVAL で、ファイルを
 * 調べない（Codex のレビュー L2-M02。シェルからは起きない）。65,535 文字（和が 4 に戻る）と、2 つ目の引数で
 * 一周する場合も。
 */
TEST(argument_length_does_not_wrap)
{
    static char  text[65536];
    static char *one[2];
    static char *two[3];
    header_t     header = good_header();

    memset(text, 'a', sizeof text - 1);
    start();
    put_lrx("/bin/x", &header);
    one[0] = text + sizeof text - 1 - 65531;
    CHECK_REJECTED(program_run("/bin/none", 1, one), -EINVAL);
    one[0] = text + sizeof text - 1 - 65535;
    CHECK_REJECTED(program_run("/bin/x", 1, one), -EINVAL);
    two[0] = "x";
    two[1] = text + sizeof text - 1 - 65528; /* 6 + 2 + 65,529 = 65,537 */
    CHECK_REJECTED(program_run("/bin/x", 2, two), -EINVAL);
    CHECK_INT(bios_test_fs_total_calls(), 0);
}

TEST(argument_count_is_checked_first)
{
    static char *seventeen[K_ARG_MAX + 2] = {"x", "1", "2", "3", "4", "5", "6", "7", "8",
                                             "9", "a", "b", "c", "d", "e", "f", "g", NULL};
    start();
    /* ファイルが無くても、引数の誤りが先（5 章。シェルからは起きない） */
    CHECK_REJECTED(program_run("/bin/none", 0, args_x), -EINVAL);
    CHECK_REJECTED(program_run("/bin/none", K_ARG_MAX + 1, seventeen), -EINVAL);
    CHECK_INT(bios_test_fs_total_calls(), 0);
}

/* ---- 開く前の検査（順 1〜4）---- */

TEST(before_opening)
{
    header_t header = good_header();
    static char long_name[80];
    start();
    put_lrx("/bin/x", &header);
    CHECK_REJECTED(program_run("/bin/none", 1, args_x), -ENOENT);           /* 順 1 */
    CHECK_REJECTED(program_run("/bin", 1, args_x), -EISDIR);                /* 順 2 */
    CHECK_REJECTED(program_run("/", 1, args_x), -EISDIR);
    CHECK_REJECTED(program_run("/dev", 1, args_x), -EISDIR);
    CHECK_REJECTED(program_run("/dev/tty", 1, args_x), -ENOEXEC);           /* 順 3: 開かない */
    CHECK_REJECTED(program_run("/dev/null", 1, args_x), -ENOEXEC);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_OPEN), 0);
    memset(long_name, 'b', sizeof long_name - 1);
    CHECK_REJECTED(program_run(long_name, 1, args_x), -ENAMETOOLONG);       /* パスの誤り */
    CHECK_REJECTED(program_run("", 1, args_x), -ENOENT);
    /* 相対パスは、カレントディレクトリから */
    path_cwd[0] = '/';
    memcpy(path_cwd + 1, "bin", 4);
    CHECK_INT(program_run("x", 1, args_x), 0);
    CHECK_INT(program_run("./x", 1, args_x), 0);
    CHECK_INT(program_run("../bin/x", 1, args_x), 0);
    CHECK_INT(app_calls, 3);
}

TEST(open_errors)
{
    header_t header = good_header();
    int16_t  fd;
    start();
    put_lrx("/bin/x", &header);
    /* 書くために開かれている（要件 FS-09。cat x > /bin/x の形）: 順 4 の EBUSY */
    fd = k_open("/bin/x", O_WRITE);
    CHECK_INT(fd, 3);
    CHECK_INT(run_x(), -EBUSY);
    CHECK_INT(app_calls, 0);
    CHECK_INT(k_close((uint16_t)fd), 0);
    /* FD が足りない: EMFILE */
    for (fd = 3; fd < LRX_FD_MAX; fd++) {
        CHECK_INT(k_open("/dev/null", O_READ), fd);
    }
    CHECK_INT(run_x(), -EMFILE);
    /* 順 1〜3 は開く前なので、FD が足りなくても、種類の誤りが先（要件 ERR-05。デバイスを開かない） */
    CHECK_INT(program_run("/dev/tty", 1, args_x), -ENOEXEC);
    CHECK_INT(program_run("/dev/null", 1, args_x), -ENOEXEC);
    CHECK_INT(program_run("/bin", 1, args_x), -EISDIR);
    CHECK_INT(program_run("/bin/none", 1, args_x), -ENOENT);
    CHECK_INT(app_calls, 0);
    CHECK(app_area_untouched());
    for (fd = 3; fd < LRX_FD_MAX; fd++) {
        CHECK_INT(k_close((uint16_t)fd), 0);
    }
    /* HostFS が無い: 順 1 の EIO */
    bios_test_set_storage(-EIO, 0);
    CHECK_REJECTED(run_x(), -EIO);
}

/* ---- 開いた後の検査（順 5〜18）---- */

TEST(file_size_after_opening)
{
    header_t header = good_header();
    start();
    /* 順 5: 開いた後の stat が失敗（開く前の stat は通る）。1 回だけ閉じて、そのエラー */
    put_lrx("/bin/x", &header);
    bios_test_fs_inject(BIOS_TEST_FS_STAT, 1, -EIO);
    CHECK_REJECTED(run_x(), -EIO);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 1);
    /* 32 バイトより小さい・空のファイル */
    bios_test_fs_put("/bin/x", "LRX\x1A", 4);
    CHECK_REJECTED(run_x(), -ENOEXEC);
    bios_test_fs_put("/bin/x", "", 0);
    CHECK_REJECTED(run_x(), -ENOEXEC);
    put_lrx_sized("/bin/x", &header, 0);
    bios_test_fs_put("/bin/x", file, 31);
    CHECK_REJECTED(run_x(), -ENOEXEC);
    /* 順 5 は順 6 より先: 32 バイトより小さいファイルは読まない（読みの誤りを仕掛けても EIO にならない） */
    start();
    put_lrx_sized("/bin/x", &header, 0);
    bios_test_fs_put("/bin/x", file, 31);
    bios_test_fs_inject(BIOS_TEST_FS_READ, 0, -EIO);
    CHECK_REJECTED(run_x(), -ENOEXEC);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_READ), 0);
}

TEST(read_errors)
{
    header_t header = good_header();
    /* 順 6: ヘッダの読みが失敗。1 回だけ閉じて、そのエラー */
    start();
    put_lrx("/bin/x", &header);
    bios_test_fs_inject(BIOS_TEST_FS_READ, 0, -EIO);
    CHECK_REJECTED(run_x(), -EIO);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 1);
    /* 順 17: ヘッダの後の、イメージの読みが失敗（仕掛けは何も書かないので、アプリの領域も変わらない） */
    start();
    put_lrx("/bin/x", &header);
    bios_test_fs_inject(BIOS_TEST_FS_READ, 1, -EIO);
    CHECK_REJECTED(run_x(), -EIO);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 1);
    /* 読めた長さが 0（ファイルが先に終わった）: 順 6・17 の「短い」で ENOEXEC */
    start();
    put_lrx("/bin/x", &header);
    bios_test_fs_inject(BIOS_TEST_FS_READ, 0, 0);
    CHECK_REJECTED(run_x(), -ENOEXEC);
    start();
    put_lrx("/bin/x", &header);
    bios_test_fs_inject(BIOS_TEST_FS_READ, 1, 0);
    CHECK_REJECTED(run_x(), -ENOEXEC);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 1);
}

/* path の LRX（header）が、順 7〜16 のどれかで断られることを確かめる */
static void check_header_rejected(const header_t *header, int16_t error, int line)
{
    int before = test_failures;
    start();
    put_lrx("/bin/x", header);
    CHECK_REJECTED(run_x(), error);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 1);
    if (test_failures != before) {
        printf("  (header case at line %d)\n", line);
    }
}

static void check_header_accepted(const header_t *header, int line)
{
    int before = test_failures;
    start();
    put_lrx("/bin/x", header);
    CHECK_INT(run_x(), 0);
    CHECK_INT(app_calls, 1);
    if (test_failures != before) {
        printf("  (header case at line %d)\n", line);
    }
}

#define REJECTED(header, error) check_header_rejected(&(header), (error), __LINE__)
#define ACCEPTED(header)        check_header_accepted(&(header), __LINE__)

TEST(each_header_field)
{
    header_t base = good_header();
    header_t header;
    int      index;

    /* 順 7: 識別子の 4 バイト */
    for (index = 0; index < 4; index++) {
        header = base;
        header.bytes[index] ^= 0x20;
        REJECTED(header, -ENOEXEC);
    }
    /* 順 8〜10: 形式の版・CPU・ABI（0 と 2） */
    for (index = LRX_OFF_FORMAT; index <= (int)LRX_OFF_ABI; index++) {
        header = base;
        header.bytes[index] = 0;
        REJECTED(header, -ENOEXEC);
        header.bytes[index] = 2;
        REJECTED(header, -ENOEXEC);
    }
    /* 順 11: 予約（位置 7 と、18〜31 のどれか 1 つ） */
    header = base;
    header.bytes[LRX_OFF_RESERVED0] = 1;
    REJECTED(header, -ENOEXEC);
    for (index = LRX_OFF_RESERVED; index < (int)LRX_HEADER_SIZE; index++) {
        header = base;
        header.bytes[index] = 0x80;
        REJECTED(header, -ENOEXEC);
    }
    /* 順 12: load */
    header = base;
    header.load = 0x0000;
    REJECTED(header, -ENOEXEC);
    header.load = 0x0101;
    REJECTED(header, -ENOEXEC);
    header.load = 0x0200;
    header.entry = 0x0200;
    REJECTED(header, -ENOEXEC);
}

TEST(file_size_must_match)
{
    /* 順 13（EF-02）: ファイルの大きさは、ちょうど 32 + image_size */
    header_t header = good_header();
    start();
    put_lrx_sized("/bin/x", &header, 15);
    CHECK_REJECTED(run_x(), -ENOEXEC);
    put_lrx_sized("/bin/x", &header, 17);
    CHECK_REJECTED(run_x(), -ENOEXEC);
    put_lrx_sized("/bin/x", &header, 16);
    CHECK_INT(run_x(), 0);
}

TEST(entry_and_stack_bounds)
{
    header_t header = good_header();
    /* 順 14: entry は load 以上、load + image_size 未満 */
    header.entry = LRX_LOAD - 1u;
    REJECTED(header, -ENOEXEC);
    header.entry = LRX_LOAD;
    ACCEPTED(header);
    header.entry = LRX_LOAD + 15u;
    ACCEPTED(header);
    header.entry = LRX_LOAD + 16u;
    REJECTED(header, -ENOEXEC);
    header.entry = 0x0000;
    REJECTED(header, -ENOEXEC);
    header.entry = 0xFFFF;
    REJECTED(header, -ENOEXEC);
    /*
     * entry が load より前で、image_size が 0xFF01 以上: 16 ビットの entry − load（0xFF00 以上）は image_size より
     * 小さくなりうるので、entry < load を別に確かめる（順 16 の ENOMEM より先に ENOEXEC）。ホストの int は 32 ビット
     * なので、この差はここでは出ない。Z80 の program.test.ts が確かめる
     */
    header = good_header();
    header.entry = 0x0000;
    header.image_size = 0xFFFF;
    REJECTED(header, -ENOEXEC);
    /* image_size が 0（ファイルは 32 バイト）: どの entry も通らない */
    header = good_header();
    header.image_size = 0;
    header.entry = LRX_LOAD;
    REJECTED(header, -ENOEXEC);
    /* 順 15: stack_size は 64 以上 */
    header = good_header();
    header.stack_size = LRX_STACK_MIN - 1u;
    REJECTED(header, -ENOEXEC);
    header.stack_size = 0;
    REJECTED(header, -ENOEXEC);
    header.stack_size = LRX_STACK_MIN;
    ACCEPTED(header);
}

TEST(fits_in_the_app_area)
{
    header_t header = good_header();
    /* 順 16: load + image + bss + stack が 0x9F00 ちょうどは通り、1 バイト超えると ENOMEM */
    header.image_size = 16;
    header.bss_size = (uint16_t)(0x9F00 - LRX_LOAD - 16 - 1024);
    header.stack_size = 1024;
    ACCEPTED(header);
    header.bss_size++;
    REJECTED(header, -ENOMEM);
    header.bss_size = 0;
    header.stack_size = (uint16_t)(0x9F00 - LRX_LOAD - 16);
    ACCEPTED(header);
    header.stack_size++;
    REJECTED(header, -ENOMEM);
    /* 16 ビットであふれる組み合わせ（和は 0x10000 を超える）も ENOMEM */
    header.stack_size = 0xFFFF;
    REJECTED(header, -ENOMEM);
    header.stack_size = LRX_STACK_MIN;
    header.bss_size = 0xFFFF;
    REJECTED(header, -ENOMEM);
    /* image_size が 0xFEFF・0xFF00・0xFFFF（ファイルも合わせる）: 順 14 を通って、順 16 の ENOMEM（8 章） */
    header = good_header();
    header.entry = LRX_LOAD;
    header.image_size = 0xFEFF;
    REJECTED(header, -ENOMEM);
    header.image_size = 0xFF00;
    REJECTED(header, -ENOMEM);
    header.image_size = 0xFFFF;
    REJECTED(header, -ENOMEM);
    /* そのとき、entry が 0x0000（16 ビットで load + image が回る値）でも、順 14 で断る */
    header.entry = 0x0000;
    REJECTED(header, -ENOEXEC);
}

TEST(order_of_checks)
{
    /* 2 つの行に当たるヘッダは、上の行のエラー（要件 ERR-05） */
    header_t header = good_header();
    header.bytes[0] = 'l';
    header.stack_size = 0xFFFF; /* 識別子が違い、大きすぎる → ENOEXEC */
    REJECTED(header, -ENOEXEC);
    header = good_header();
    header.bytes[20] = 1;
    header.load = 0x0200; /* 予約が 0 でなく、load も違う → ENOEXEC */
    REJECTED(header, -ENOEXEC);
    header = good_header();
    header.stack_size = 0;
    header.bss_size = 0xFFFF; /* stack_size が 0 で、合計も超える → ENOEXEC */
    REJECTED(header, -ENOEXEC);
}

TEST(close_errors)
{
    header_t header = good_header();
    /* 順 18 の close だけが失敗: そのエラー。FD は空き、もう一度は閉じない。アプリは動かない（SC-17） */
    start();
    put_lrx("/bin/x", &header);
    bios_test_fs_inject(BIOS_TEST_FS_CLOSE, 0, -EIO);
    CHECK_INT(run_x(), -EIO);
    CHECK_INT(app_calls, 0);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 1);
    CHECK_INT(bios_test_fs_open_handles(), 1); /* HostFS の側にハンドルが残る（要件 EXE-06 の例外） */
    CHECK_INT(k_open("/dev/null", O_READ), 3);
    /* 順 5〜17 で断ったときの close の失敗は捨てて、初めのエラー */
    start();
    header.bytes[0] = 0;
    put_lrx("/bin/x", &header);
    bios_test_fs_inject(BIOS_TEST_FS_CLOSE, 0, -EIO);
    CHECK_INT(run_x(), -ENOEXEC);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 1);
    CHECK_INT(k_open("/dev/null", O_READ), 3);
}

/* ---- Ctrl-C で終わる ---- */

static uint16_t app_exit_eintr(uint16_t argc, uint16_t argv)
{
    (void)argc;
    (void)argv;
    program_exit(-EINTR);
    return 0;
}

TEST(status_of_program_exit)
{
    header_t header = good_header();
    start();
    put_lrx("/bin/x", &header);
    bios_test_set_app(app_exit_eintr);
    CHECK_INT(run_x(), -EINTR);
    CHECK(!bios_test_program_running());
}

/* ---- コマンドの前後の控えと後始末（AD-06。要件 EXE-06）---- */

TEST(cleanup_closes_fds_3_to_7)
{
    int16_t fd;
    start();
    bios_test_fs_put("/f", "abc", 3);
    k_fd_save();
    CHECK_INT(k_open("/f", O_READ), 3);
    CHECK_INT(k_opendir("/"), 4);
    CHECK_INT(k_opendir("/dev"), 5);
    CHECK_INT(k_open("/dev/null", O_WRITE), 6);
    CHECK_INT(k_open("/f", O_READ), 7);
    CHECK_INT(k_close(6), 0); /* 空きの FD は閉じない */
    CHECK_INT(bios_test_fs_open_handles(), 3);
    command_cleanup();
    CHECK_INT(bios_test_fs_open_handles(), 0);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 2);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSEDIR), 1);
    for (fd = 3; fd < LRX_FD_MAX; fd++) {
        CHECK_INT(k_open("/dev/null", O_READ), fd);
    }
    command_cleanup();
    /* 閉じるときのエラーは捨て、FD は空く（SC-17） */
    k_fd_save();
    CHECK_INT(k_open("/f", O_READ), 3);
    bios_test_fs_inject(BIOS_TEST_FS_CLOSE, 0, -EIO);
    command_cleanup();
    CHECK_INT(k_open("/dev/null", O_READ), 3);
    CHECK_INT(bios_test_output_length(), 0);
}

TEST(cleanup_restores_fds_0_to_2)
{
    start();
    bios_test_fs_put("/f", "", 0);
    k_fd_save();
    /* FD 1 を閉じてファイルを開き直す・FD 2 を閉じたまま・FD 0 を閉じて /dev/tty を開き直す */
    CHECK_INT(k_close(1), 0);
    CHECK_INT(k_open("/f", O_WRITE), 1);
    CHECK_INT(k_close(2), 0);
    CHECK_INT(k_close(0), 0);
    CHECK_INT(k_open("/dev/tty", O_READ), 0);
    command_cleanup();
    CHECK_INT(bios_test_fs_open_handles(), 0); /* FD 1 のファイルは閉じた */
    /* どれも、起動の時の tty に戻る */
    CHECK_INT(k_write(1, (const uint8_t *)"a\n", 2), 2);
    CHECK_INT(k_write(2, (const uint8_t *)"b\n", 2), 2);
    CHECK_INT(k_write(0, (const uint8_t *)"c", 1), -EBADF);
    CHECK_BYTES(bios_test_output(), bios_test_output_length(), "a\r\nb\r\n");
    CHECK_INT(k_open("/dev/null", O_READ), 3);
}

TEST(cleanup_compares_the_device)
{
    /* FD 1 を /dev/null（種類と向きは tty と同じで、デバイスが違う）に替えても、tty に戻す */
    start();
    k_fd_save();
    CHECK_INT(k_close(1), 0);
    CHECK_INT(k_open("/dev/null", O_WRITE), 1);
    CHECK_INT(k_write(1, (const uint8_t *)"lost", 4), 4);
    command_cleanup();
    CHECK_INT(k_write(1, (const uint8_t *)"a", 1), 1);
    CHECK_BYTES(bios_test_output(), bios_test_output_length(), "a");
}

TEST(cleanup_uses_the_saved_entries)
{
    /* 控えたときの中身に戻す（控えの前に差し替えた FD 1 は、閉じずに、そのまま） */
    size_t               length = 0;
    const unsigned char *data;
    start();
    bios_test_fs_put("/f", "", 0);
    CHECK_INT(k_close(1), 0);
    CHECK_INT(k_open("/f", O_WRITE), 1);
    k_fd_save();
    command_cleanup();
    CHECK_INT(bios_test_fs_open_handles(), 1);
    CHECK_INT(k_write(1, (const uint8_t *)"x", 1), 1);
    CHECK_INT(bios_test_output_length(), 0);
    data = bios_test_fs_get("/f", &length);
    CHECK(data != NULL && length == 1 && data[0] == 'x');
}

TEST(cleanup_discards_unread_tty_input)
{
    /* SC-14: プログラムの読み残しは、後始末で捨てる */
    uint8_t buf[4];
    start();
    bios_test_type("abc\r");
    CHECK_INT(k_read(0, buf, 1), 1);
    CHECK_INT(buf[0], 'a');
    k_fd_save();
    command_cleanup();
    bios_test_type("z\r");
    CHECK_INT(k_read(0, buf, 4), 2);
    CHECK_BYTES(buf, 2, "z\n");
}

/* ---- FD の項目を移す（AD-31。要件 SH-03）---- */

TEST(take_moves_the_entry_out)
{
    /* 取り出した FD は空きになり、項目は entry に移る。置き直せば、同じファイルを同じ位置から読める */
    k_fd_entry_t entry;
    uint8_t      buf[4];
    start();
    bios_test_fs_put("/f", "abc", 3);
    CHECK_INT(k_open("/f", O_READ), 3);
    CHECK_INT(k_read(3, buf, 1), 1);
    CHECK_INT(k_fd_take(3, &entry), 0);
    CHECK_INT(k_read(3, buf, 1), -EBADF);
    CHECK_INT(k_close(3), -EBADF);
    CHECK_INT(bios_test_fs_open_handles(), 1); /* 閉じていない */
    CHECK_INT(k_open("/dev/null", O_READ), 3); /* 空いた番号を使える */
    k_fd_put(5, &entry);
    CHECK_INT(k_read(5, buf, 4), 2);
    CHECK_BYTES(buf, 2, "bc");
    CHECK_INT(k_write(5, buf, 1), -EBADF); /* 向きも移る */
    CHECK_INT(k_close(5), 0);
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

TEST(take_errors_keep_the_entry)
{
    /* 8 以上と空きの FD は EBADF で、entry を変えない */
    k_fd_entry_t entry;
    start();
    entry.kind = 0x5A;
    entry.mode = 0xA5;
    entry.value = 0x3C;
    CHECK_INT(k_fd_take(3, &entry), -EBADF);
    CHECK_INT(k_fd_take(LRX_FD_MAX, &entry), -EBADF);
    CHECK_INT(k_fd_take(0xFFFFu, &entry), -EBADF);
    CHECK_INT(k_close(2), 0);
    CHECK_INT(k_fd_take(2, &entry), -EBADF);
    CHECK_INT(entry.kind, 0x5A);
    CHECK_INT(entry.mode, 0xA5);
    CHECK_INT(entry.value, 0x3C);
}

TEST(take_and_put_every_kind)
{
    /* ディレクトリと /dev の一覧も移せる（一覧は、次に返す番号も移る） */
    k_fd_entry_t entry;
    lrx_dirent_t ent;
    start();
    bios_test_fs_put("/bin/a", "", 0);
    CHECK_INT(k_opendir("/bin"), 3);
    CHECK_INT(k_fd_take(3, &entry), 0);
    k_fd_put(4, &entry);
    CHECK_INT(k_readdir(4, &ent), 1);
    CHECK(strcmp(ent.name, "a") == 0);
    CHECK_INT(k_closedir(4), 0);
    CHECK_INT(k_opendir("/dev"), 3);
    CHECK_INT(k_readdir(3, &ent), 1);
    CHECK_INT(k_fd_take(3, &entry), 0);
    k_fd_put(6, &entry);
    CHECK_INT(k_readdir(6, &ent), 1);
    CHECK(strcmp(ent.name, "led") == 0);
    CHECK_INT(k_closedir(6), 0);
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

TEST(put_does_not_close_and_empties_the_entry)
{
    /* 置く先の今の中身は閉じない（控えの中身の持ち主は控え）。置いた後の entry は空で、もう一度置いても何もしない */
    k_fd_entry_t entry;
    start();
    bios_test_fs_put("/f", "", 0);
    k_fd_save();
    CHECK_INT(k_open("/f", O_WRITE), 3);
    CHECK_INT(k_fd_take(3, &entry), 0);
    k_fd_put(1, &entry);
    CHECK_INT(k_write(1, (const uint8_t *)"x", 1), 1);
    k_fd_put(1, &entry); /* 空: FD 1 はファイルのまま */
    k_fd_put(3, &entry); /* 空: FD 3 は空きのまま */
    CHECK_INT(k_write(1, (const uint8_t *)"y", 1), 1);
    CHECK_INT(k_close(3), -EBADF);
    CHECK_INT(bios_test_output_length(), 0);
    /* 後始末: 控えと違う FD 1 を閉じて、tty に戻す */
    command_cleanup();
    CHECK_INT(bios_test_fs_open_handles(), 0);
    CHECK_INT(k_write(1, (const uint8_t *)"z", 1), 1);
    CHECK_BYTES(bios_test_output(), bios_test_output_length(), "z");
    {
        size_t               length = 0;
        const unsigned char *data = bios_test_fs_get("/f", &length);
        CHECK(data != NULL && length == 2 && memcmp(data, "xy", 2) == 0);
    }
}

TEST(put_over_a_file_leaves_it_open)
{
    /* 置く先がファイルでも閉じない（シェルは、控えと同じ中身の FD 0・1 にだけ置く。AD-23） */
    k_fd_entry_t entry;
    start();
    bios_test_fs_put("/a", "", 0);
    bios_test_fs_put("/b", "", 0);
    CHECK_INT(k_open("/a", O_READ), 3);
    CHECK_INT(k_open("/b", O_READ), 4);
    CHECK_INT(k_fd_take(4, &entry), 0);
    k_fd_put(3, &entry);
    CHECK_INT(bios_test_fs_open_handles(), 2);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 0);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(bios_test_fs_open_handles(), 1); /* /a のハンドルは、持ち主が無いまま残る */
}

/* ---- 保留の項目を閉じる（AD-23 の「実装」。syscall.md の 9 章）---- */

TEST(drop_closes_the_entry_outside_the_table)
{
    /* 表から取り出した項目を、FD の表を通さずに閉じて空にする。もう一度呼んでも何もしない。FD の表は変わらない */
    k_fd_entry_t entry;
    start();
    bios_test_fs_put("/f", "", 0);
    CHECK_INT(k_open("/f", O_WRITE), 3);
    CHECK_INT(k_fd_take(3, &entry), 0);
    CHECK_INT(k_open("/dev/null", O_READ), 3);
    k_fd_drop(&entry);
    CHECK_INT(bios_test_fs_open_handles(), 0);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 1);
    k_fd_drop(&entry);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 1);
    k_fd_put(4, &entry); /* 空: 何も置かない */
    CHECK_INT(k_close(4), -EBADF);
    CHECK_INT(k_close(3), 0); /* /dev/null はそのまま */
    /* 閉じた後は、同じファイルを書くために開ける（書き手が残っていない。FS-09） */
    CHECK_INT(k_open("/f", O_WRITE), 3);
    CHECK_INT(k_close(3), 0);
}

TEST(drop_ignores_close_errors_and_kinds)
{
    /* CLOSE のエラーは捨て、項目は空になる（SC-17）。ディレクトリは CLOSEDIR、デバイスと一覧は HostFS に送らない */
    k_fd_entry_t entry;
    start();
    bios_test_fs_put("/f", "", 0);
    CHECK_INT(k_open("/f", O_WRITE), 3);
    CHECK_INT(k_fd_take(3, &entry), 0);
    bios_test_fs_inject(BIOS_TEST_FS_CLOSE, 0, -EIO);
    k_fd_drop(&entry);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 1);
    k_fd_drop(&entry);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 1);
    CHECK_INT(bios_test_fs_open_handles(), 1); /* HostFS のハンドルは残る（SC-17 の例外） */
    CHECK_INT(k_opendir("/"), 3);
    CHECK_INT(k_fd_take(3, &entry), 0);
    k_fd_drop(&entry);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSEDIR), 1);
    CHECK_INT(k_open("/dev/tty", O_WRITE), 3);
    CHECK_INT(k_fd_take(3, &entry), 0);
    CHECK_INT(k_opendir("/dev"), 3);
    k_fd_drop(&entry);
    CHECK_INT(k_fd_take(3, &entry), 0);
    k_fd_drop(&entry);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 1);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSEDIR), 1);
    CHECK_INT(k_open("/dev/null", O_READ), 3); /* FD 3 は空いている */
}

/* ---- デバイスの状態は FD の項目と一緒に移り、どの閉じ方でも /dev/led を確定する（AD-32。syscall.md の 4.3・4.4）---- */

static int16_t write_text(uint16_t fd, const char *text)
{
    return k_write(fd, (const uint8_t *)text, (uint16_t)strlen(text));
}

TEST(device_state_moves_with_the_entry)
{
    k_fd_entry_t entry;
    uint8_t      buf[4];
    start();
    /* /dev/led: 書きかけの行の数が、移した先の FD で続く */
    CHECK_INT(k_open("/dev/led", O_WRITE), 3);
    CHECK_INT(write_text(3, "4"), 1);
    CHECK_INT(k_fd_take(3, &entry), 0);
    CHECK_INT(k_open("/dev/led", O_WRITE), 3); /* 新しく開いた FD は、初めの状態 */
    k_fd_put(5, &entry);
    CHECK_INT(write_text(5, "2\n"), 2);
    CHECK_INT(bios_test_led(), 42);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(bios_test_led_writes(), 1);
    /* 誤りの印も移る */
    CHECK_INT(write_text(5, "x"), 1);
    CHECK_INT(k_fd_take(5, &entry), 0);
    k_fd_put(1, &entry);
    CHECK_INT(write_text(1, "\n"), -EINVAL);
    /* /dev/dip: 読んだ値と位置が移る */
    bios_test_set_dip(77);
    CHECK_INT(k_open("/dev/dip", O_READ), 3);
    CHECK_INT(k_read(3, buf, 1), 1);
    bios_test_set_dip(11);
    CHECK_INT(k_fd_take(3, &entry), 0);
    k_fd_put(0, &entry);
    CHECK_INT(k_read(0, buf, sizeof buf), 2);
    CHECK(memcmp(buf, "7\n", 2) == 0);
    CHECK_INT(k_read(0, buf, sizeof buf), 0);
}

TEST(device_close_paths_end_the_led_line)
{
    k_fd_entry_t entry;
    start();
    /* 保留の出力を閉じる k_fd_drop: 書きかけの正しい行は LED に出る */
    CHECK_INT(k_open("/dev/led", O_WRITE), 3);
    CHECK_INT(write_text(3, "7"), 1);
    CHECK_INT(k_fd_take(3, &entry), 0);
    k_fd_drop(&entry);
    CHECK_INT(bios_test_led(), 7);
    CHECK_INT(bios_test_led_writes(), 1);
    /* 誤りの行の EINVAL は捨てる（LED は変わらない） */
    CHECK_INT(k_open("/dev/led", O_WRITE), 3);
    CHECK_INT(write_text(3, "999"), 3);
    CHECK_INT(k_fd_take(3, &entry), 0);
    k_fd_drop(&entry);
    CHECK_INT(bios_test_led(), 7);
    /* 後始末: FD 3〜7 と、控えと違う FD 0〜2 を閉じるところで確定する */
    k_fd_save();
    CHECK_INT(k_close(1), 0);
    CHECK_INT(k_open("/dev/led", O_WRITE), 1);
    CHECK_INT(write_text(1, "12"), 2);
    CHECK_INT(k_open("/dev/led", O_WRITE), 3);
    CHECK_INT(write_text(3, "34"), 2);
    CHECK_INT(k_open("/dev/led", O_WRITE), 4);
    CHECK_INT(write_text(4, "-"), 1);
    command_cleanup();
    CHECK_INT(bios_test_led(), 12); /* FD 3・4 の後に FD 1 を閉じる。FD 4 の誤りは捨てる */
    CHECK_INT(bios_test_led_writes(), 3);
    CHECK_INT(k_open("/dev/null", O_READ), 3); /* どれも空いた */
    CHECK_INT(write_text(1, "x\n"), 2); /* FD 1 は控えの tty に戻った */
}

int main(void)
{
    RUN(loads_and_starts);
    RUN(bss_of_zero_bytes_and_repeated_runs);
    RUN(short_reads_are_repeated);
    RUN(arguments);
    RUN(sixteen_arguments_and_256_bytes);
    RUN(argument_length_does_not_wrap);
    RUN(argument_count_is_checked_first);
    RUN(before_opening);
    RUN(open_errors);
    RUN(file_size_after_opening);
    RUN(read_errors);
    RUN(each_header_field);
    RUN(file_size_must_match);
    RUN(entry_and_stack_bounds);
    RUN(fits_in_the_app_area);
    RUN(order_of_checks);
    RUN(close_errors);
    RUN(status_of_program_exit);
    RUN(cleanup_closes_fds_3_to_7);
    RUN(cleanup_restores_fds_0_to_2);
    RUN(cleanup_compares_the_device);
    RUN(cleanup_uses_the_saved_entries);
    RUN(cleanup_discards_unread_tty_input);
    RUN(take_moves_the_entry_out);
    RUN(take_errors_keep_the_entry);
    RUN(take_and_put_every_kind);
    RUN(put_does_not_close_and_empties_the_entry);
    RUN(put_over_a_file_leaves_it_open);
    RUN(drop_closes_the_entry_outside_the_table);
    RUN(drop_ignores_close_errors_and_kinds);
    RUN(device_state_moves_with_the_entry);
    RUN(device_close_paths_end_the_led_line);
    return test_finish("test_program");
}
