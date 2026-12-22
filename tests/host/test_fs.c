/* SPDX-License-Identifier: MIT */
/*
 * パスの解決・FD の表・`/dev`・ファイルの API（k_*）のテスト（fs/path.c、kernel/fd.c、kernel/device.c）。
 * テスト用の BIOS のメモリの FS を、HostFS の代わりに使う（docs/bios.md の 8 章）。
 *
 * docs/syscall.md の 1.5（パスの解決）、1.6（FD、SC-03）、2 章（型と定数、SC-09）、3 章（各表の順、SC-04、SC-17）、
 * 4.1（`/dev` の表、SC-06、SC-07）、4.3（/dev/led、SC-13）、4.4（/dev/dip）、SC-20、9 章、10 章の「パスの解決」「FD」
 * 「open のフラグ」「/dev」「/dev/led」「/dev/dip」。
 * 要件 FS-01、FS-02、SYS-05、SYS-06、DEV-01〜DEV-04、DEV-06、ERR-05、MEM-05、BOOT-02、TST-01、TST-02 の 9。
 */
#include <lrexos/bios.h>
#include <lrexos/errno.h>
#include <lrexos/types.h>

#include "../../kernel/kernel.h"
#include "bios_test.h"
#include "test.h"

/* ---- 道具 ---- */

/* 長さ length の文字 c の並び（NUL で終える）。 */
static const char *repeat(char *buf, char c, size_t length)
{
    memset(buf, c, length);
    buf[length] = 0;
    return buf;
}

/* cwd から path を解決する。 */
static int16_t resolve(const char *cwd, const char *path)
{
    strcpy(path_cwd, cwd);
    return path_resolve(path);
}

/* 解決が成功し、結果が expected で、戻り値がその長さで、カレントディレクトリが変わらない。 */
#define CHECK_RESOLVE(cwd, path, expected)                         \
    do {                                                           \
        CHECK_INT(resolve((cwd), (path)), (long)strlen(expected)); \
        CHECK(strcmp(path_buf, (expected)) == 0);                  \
        CHECK(strcmp(path_cwd, (cwd)) == 0);                       \
    } while (0)

/* テストの初め: テスト用の BIOS を空にし、FD とカレントディレクトリを起動の時の状態にする。HostFS に接続する。 */
static void start(void)
{
    bios_test_reset();
    bios_test_set_storage(0, 1);
    k_fd_init();
}

static int16_t write_text(uint16_t fd, const char *text)
{
    return k_write(fd, (const uint8_t *)text, (uint16_t)strlen(text));
}

/* ---- 型と定数（2 章。SC-09: BIOS と同じ値）---- */

TEST(types)
{
    lrx_dirent_t  ent;
    lrx_utsname_t uts;

    CHECK_INT(O_READ, 0x01);
    CHECK_INT(O_WRITE, 0x02);
    CHECK_INT(O_CREATE, 0x04);
    CHECK_INT(O_TRUNC, 0x08);
    CHECK_INT(O_APPEND, 0x10);
    CHECK_INT(O_READ, BIOS_O_READ);
    CHECK_INT(O_WRITE, BIOS_O_WRITE);
    CHECK_INT(O_CREATE, BIOS_O_CREATE);
    CHECK_INT(O_TRUNC, BIOS_O_TRUNC);
    CHECK_INT(O_APPEND, BIOS_O_APPEND);
    CHECK_INT(LRX_TYPE_FILE, 1);
    CHECK_INT(LRX_TYPE_DIR, 2);
    CHECK_INT(LRX_TYPE_DEV, 3);
    CHECK_INT(LRX_TYPE_FILE, BIOS_TYPE_FILE);
    CHECK_INT(LRX_TYPE_DIR, BIOS_TYPE_DIR);
    /* 上限（2.4。正本は要件 MEM-05、FS-02、SYS-04） */
    CHECK_INT(LRX_PATH_MAX, 127);
    CHECK_INT(LRX_NAME_MAX, 63);
    CHECK_INT(LRX_IO_MAX, 32767);
    CHECK_INT(LRX_FD_MAX, 8);
    CHECK_INT(LRX_ARG_MAX, 16);
    CHECK_INT(LRX_PATH_MAX, BIOS_PATH_MAX);
    CHECK_INT(LRX_NAME_MAX, BIOS_NAME_MAX);
    CHECK_INT(LRX_IO_MAX, BIOS_IO_MAX);
    CHECK_INT(LRX_ARG_MAX, K_ARG_MAX);
    CHECK_INT(K_PATH_SIZE, 128);
    CHECK_INT(sizeof ent.name, 64);
    CHECK_INT(sizeof uts.sysname, 16);
    CHECK_INT(sizeof uts.release, 16);
    CHECK_INT(sizeof uts.machine, 16);
    /* BD-09: BIOS の結果の構造体は、LrexOS の構造体と同じ型 */
    {
        bios_stat_t   *bios_st = (lrx_stat_t *)0;
        bios_dirent_t *bios_ent = (lrx_dirent_t *)0;
        CHECK(bios_st == 0 && bios_ent == 0);
    }
}

/* ---- パスの解決（1.5）---- */

TEST(resolve_basic)
{
    CHECK_INT(resolve("/", ""), -ENOENT); /* 1: 空 */
    CHECK_INT(resolve("/home", ""), -ENOENT);
    CHECK_RESOLVE("/", "/", "/");
    CHECK_RESOLVE("/home", "/", "/");
    CHECK_RESOLVE("/", "//", "/");
    CHECK_RESOLVE("/", "/.", "/");
    CHECK_RESOLVE("/", "/..", "/"); /* ルートより上は、ルートのまま */
    CHECK_RESOLVE("/", "/../../..", "/");
    CHECK_RESOLVE("/", "/bin//ls", "/bin/ls"); /* 重なった `/` */
    CHECK_RESOLVE("/", "/bin/ls/", "/bin/ls"); /* 末尾の `/` */
    CHECK_RESOLVE("/", "///bin///ls///", "/bin/ls");
    CHECK_RESOLVE("/", "/a/./b/../c", "/a/c");
    CHECK_RESOLVE("/", "/a/b/../../c", "/c");
    CHECK_RESOLVE("/", "/a/../../c", "/c");
    CHECK_RESOLVE("/", "/...", "/..."); /* `.` と `..` のほかの、点で始まる名前は普通の名前 */
    CHECK_RESOLVE("/", "/.a/..b", "/.a/..b");
}

TEST(resolve_relative)
{
    /* 2: 先頭が `/` でなければ、カレントディレクトリから */
    CHECK_RESOLVE("/", "a", "/a");
    CHECK_RESOLVE("/", ".", "/");
    CHECK_RESOLVE("/", "..", "/");
    CHECK_RESOLVE("/home", "a", "/home/a");
    CHECK_RESOLVE("/home", "./a", "/home/a");
    CHECK_RESOLVE("/home", "../a", "/a");
    CHECK_RESOLVE("/home", ".", "/home");
    CHECK_RESOLVE("/home", "..", "/");
    CHECK_RESOLVE("/home", "../..", "/");
    CHECK_RESOLVE("/home/user", "../x/./y/", "/home/x/y");
    CHECK_RESOLVE("/home", "a//b", "/home/a/b");
}

TEST(resolve_control)
{
    char long_name[80];

    /* (a) 制御文字（0x01〜0x1F・0x7F）は EINVAL。空白と 0x80 以上は名前に使える */
    CHECK_INT(resolve("/", "/a\x01"), -EINVAL);
    CHECK_INT(resolve("/", "/a\x1F" "b"), -EINVAL);
    CHECK_INT(resolve("/", "/a\x7F"), -EINVAL);
    CHECK_INT(resolve("/", "\t"), -EINVAL);
    CHECK_RESOLVE("/", "/a b", "/a b");
    CHECK_RESOLVE("/", "/\x80\xFF~", "/\x80\xFF~");
    /* (a)・(b) は、後の `..` で消える名前にも行う */
    CHECK_INT(resolve("/", "bad\x01/../x"), -EINVAL);
    repeat(long_name, 'a', 64);
    {
        char path[100];
        snprintf(path, sizeof path, "/%s/../x", long_name);
        CHECK_INT(resolve("/", path), -ENAMETOOLONG);
    }
    /* (a) は (b) より先: 長い名前の終わりの制御文字 */
    repeat(long_name, 'a', 70);
    long_name[69] = 0x01;
    {
        char path[100];
        snprintf(path, sizeof path, "/%s", long_name);
        CHECK_INT(resolve("/", path), -EINVAL);
    }
    /* 名前は左から: 前の名前の (b) が、後の名前の (a) より先 */
    {
        char path[100];
        snprintf(path, sizeof path, "/%s/b\x01", repeat(long_name, 'a', 64));
        CHECK_INT(resolve("/", path), -ENAMETOOLONG);
        snprintf(path, sizeof path, "/b\x01/%s", repeat(long_name, 'a', 64));
        CHECK_INT(resolve("/", path), -EINVAL);
    }
}

TEST(resolve_lengths)
{
    char name_a[256];
    char name_b[80];
    char path[300];
    char expected[300];

    /* (b) 名前は 63 バイトまで */
    snprintf(path, sizeof path, "/%s", repeat(name_a, 'a', 63));
    CHECK_RESOLVE("/", path, path);
    snprintf(path, sizeof path, "/%s", repeat(name_a, 'a', 64));
    CHECK_INT(resolve("/", path), -ENAMETOOLONG);
    CHECK_INT(resolve("/", repeat(name_a, 'a', 64)), -ENAMETOOLONG);
    CHECK_INT(resolve("/", repeat(name_a, 'a', 200)), -ENAMETOOLONG);

    /* (d) 結果は 127 バイトまで: 1 + 63 + 1 + 62 = 127 は通り、128 は ENAMETOOLONG */
    snprintf(path, sizeof path, "/%s/%s", repeat(name_a, 'a', 63), repeat(name_b, 'b', 62));
    CHECK_RESOLVE("/", path, path);
    snprintf(path, sizeof path, "/%s/%s", repeat(name_a, 'a', 63), repeat(name_b, 'b', 63));
    CHECK_INT(resolve("/", path), -ENAMETOOLONG);
    /* (d) は足した時点で判定する（後の `..` で短くなっても） */
    snprintf(path, sizeof path, "/%s/%s/..", repeat(name_a, 'a', 63), repeat(name_b, 'b', 63));
    CHECK_INT(resolve("/", path), -ENAMETOOLONG);
    /* `..` で短くしてから足せば通る */
    snprintf(path, sizeof path, "/%s/%s/../%s", repeat(name_a, 'a', 63), repeat(name_b, 'b', 62), "c");
    snprintf(expected, sizeof expected, "/%s/c", repeat(name_a, 'a', 63));
    CHECK_RESOLVE("/", path, expected);
    /* カレントディレクトリ（125 バイト）から: 1 バイトの名前で 127、2 バイトで 128 */
    snprintf(expected, sizeof expected, "/%s/%s", repeat(name_a, 'a', 63), repeat(name_b, 'b', 60));
    {
        char cwd[K_PATH_SIZE];
        strcpy(cwd, expected);
        strcat(expected, "/c");
        CHECK_RESOLVE(cwd, "c", expected);
        CHECK_INT(resolve(cwd, "cd"), -ENAMETOOLONG);
        CHECK(strcmp(path_cwd, cwd) == 0); /* 誤りのときも、カレントディレクトリは変わらない */
    }
}

TEST(resolve_utf8)
{
    /* SC-20: UTF-8 の正しさは調べない。HostFS に渡らないパスでは、正規化の結果で決まる */
    CHECK_RESOLVE("/", "/\xFF", "/\xFF");
    CHECK_RESOLVE("/", "/\xFF/../dev/null", "/dev/null");
    CHECK_RESOLVE("/", "/dev/\xFF", "/dev/\xFF");
}

/* ---- FD（1.6、SC-03）---- */

TEST(fd_initial)
{
    uint8_t buf[8];

    start();
    /* FD 0 は読むための tty、1 と 2 は書くための tty */
    CHECK_INT(write_text(1, "out\n"), 4);
    CHECK_INT(write_text(2, "err\n"), 4);
    CHECK_BYTES(bios_test_output(), bios_test_output_length(), "out\r\nerr\r\n");
    CHECK_INT(write_text(0, "x"), -EBADF);
    CHECK_INT(k_read(1, buf, 1), -EBADF);
    CHECK_INT(k_read(2, buf, 1), -EBADF);
    bios_test_type("abc\r");
    CHECK_INT(k_read(0, buf, sizeof buf), 4);
    CHECK(memcmp(buf, "abc\n", 4) == 0);
    /* 起動の時のカレントディレクトリは / */
    CHECK(strcmp(path_cwd, "/") == 0);
    CHECK_INT(bios_test_fs_total_calls(), 0);
}

TEST(fd_lowest_and_emfile)
{
    int fd;

    start();
    CHECK_INT(k_open("/dev/null", O_READ), 3);
    CHECK_INT(k_open("/dev/null", O_READ), 4);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(k_open("/dev/null", O_READ), 3); /* 空いている最小の番号 */
    for (fd = 5; fd < 8; fd++) {
        CHECK_INT(k_open("/dev/null", O_WRITE), fd);
    }
    /* 8 個とも使用中 */
    CHECK_INT(k_open("/dev/null", O_READ), -EMFILE);
    CHECK_INT(k_opendir("/dev"), -EMFILE);
    /* FD の空きは、名前を探す前に確かめる（HostFS にファイルだけが作られることが無い） */
    CHECK_INT(k_open("/new", O_WRITE | O_CREATE), -EMFILE);
    CHECK_INT(k_opendir("/"), -EMFILE);
    CHECK_INT(bios_test_fs_total_calls(), 0);
    CHECK_INT(bios_test_fs_type("/new"), 0);
    /* 順: フラグ（EINVAL）は EMFILE より先、EMFILE は `/dev` の表（EISDIR）より先 */
    CHECK_INT(k_open("/dev/null", 0), -EINVAL);
    CHECK_INT(k_open("/dev", O_READ), -EMFILE);
    CHECK_INT(k_opendir("/dev/tty"), -EMFILE);
    /* パスの解決は、どれよりも先 */
    CHECK_INT(k_open("", 0), -ENOENT);
    CHECK_INT(k_opendir(""), -ENOENT);
}

TEST(fd_reopen_standard)
{
    start();
    /* 0〜2 を閉じてもよい。その後の open は、空いた番号を返す */
    CHECK_INT(k_close(0), 0);
    CHECK_INT(k_close(1), 0);
    CHECK_INT(k_close(2), 0);
    CHECK_INT(k_open("/dev/null", O_WRITE), 0);
    CHECK_INT(k_open("/dev/tty", O_READ | O_WRITE), 1);
    CHECK_INT(write_text(1, "x"), 1);
    CHECK_INT(write_text(0, "y"), 1); /* /dev/null */
    CHECK_BYTES(bios_test_output(), bios_test_output_length(), "x");
    /* 初期化で、元に戻る */
    k_fd_init();
    CHECK_INT(write_text(0, "x"), -EBADF);
    CHECK_INT(k_open("/dev/null", O_READ), 3);
}

TEST(fd_ebadf)
{
    uint8_t      buf[4];
    lrx_dirent_t ent;
    int16_t      dir;
    int16_t      reader;
    int16_t      writer;

    start();
    bios_test_fs_put("/f", "data", 4);
    dir = k_opendir("/");
    reader = k_open("/f", O_READ);
    writer = k_open("/dev/null", O_WRITE);
    CHECK_INT(dir, 3);
    CHECK_INT(reader, 4);
    CHECK_INT(writer, 5);
    /* 番号が 8 以上（符号なしの 16 ビット。負の数も） */
    CHECK_INT(k_read(8, buf, 1), -EBADF);
    CHECK_INT(k_read(0xFFFF, buf, 1), -EBADF);
    CHECK_INT(k_write(256, buf, 1), -EBADF);
    CHECK_INT(k_close(8), -EBADF);
    CHECK_INT(k_readdir(0x8000, &ent), -EBADF);
    CHECK_INT(k_closedir(8), -EBADF);
    /* 開いていない */
    CHECK_INT(k_read(6, buf, 1), -EBADF);
    CHECK_INT(k_write(7, buf, 1), -EBADF);
    CHECK_INT(k_close(6), -EBADF);
    CHECK_INT(k_readdir(7, &ent), -EBADF);
    CHECK_INT(k_closedir(6), -EBADF);
    /* 種類が合わない */
    CHECK_INT(k_read(dir, buf, 1), -EBADF);
    CHECK_INT(k_write(dir, buf, 1), -EBADF);
    CHECK_INT(k_close(dir), -EBADF);
    CHECK_INT(k_readdir(reader, &ent), -EBADF);
    CHECK_INT(k_closedir(reader), -EBADF);
    CHECK_INT(k_readdir(1, &ent), -EBADF);
    CHECK_INT(k_closedir(0), -EBADF);
    /* 向きが合わない */
    CHECK_INT(k_write(reader, buf, 1), -EBADF);
    CHECK_INT(k_read(writer, buf, 1), -EBADF);
    /* 誤りの後も、FD はそのまま使える */
    CHECK_INT(k_read(reader, buf, 4), 4);
    CHECK_INT(k_close(reader), 0);
    CHECK_INT(k_closedir(dir), 0);
    CHECK_INT(k_close(writer), 0);
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

TEST(read_write_order)
{
    uint8_t buf[4];

    start();
    /* 3.4・3.5: EBADF → 長さが 32,767 を超える（EINVAL）→ 長さ 0（0） */
    CHECK_INT(k_read(99, buf, 40000), -EBADF);
    CHECK_INT(k_write(99, buf, 40000), -EBADF);
    CHECK_INT(k_read(99, buf, 0), -EBADF);
    CHECK_INT(k_read(1, buf, 40000), -EBADF); /* 向きの誤りも、長さより先 */
    CHECK_INT(k_read(0, buf, 32768), -EINVAL);
    CHECK_INT(k_write(1, buf, 32768), -EINVAL);
    CHECK_INT(k_write(1, buf, 0xFFFF), -EINVAL);
    /* SC-04: 長さ 0 は、番地を見ず、何もせずに 0（tty の入力を待たない） */
    CHECK_INT(k_read(0, NULL, 0), 0);
    CHECK_INT(k_write(1, NULL, 0), 0);
    CHECK_INT((long)bios_test_output_length(), 0);
    /* 32,767 は通る（/dev/null） */
    CHECK_INT(k_open("/dev/null", O_READ | O_WRITE), 3);
    CHECK_INT(k_write(3, buf, 32767), 32767);
    CHECK_INT(k_read(3, buf, 32767), 0);
}

/* ---- open のフラグ（3.2、SC-07）---- */

TEST(open_flags)
{
    /*
     * 3.2 の表から書き出した、通る組み合わせ（R=0x01 W=0x02 C=0x04 T=0x08 A=0x10）: R だけ、W に C・T・A の
     * どれか（無しを含む）、R と W に C・T・A のどれか。ほかの 15 個は EINVAL（R も W も無い、W 無しの C・T・A）。
     */
    static const unsigned valid[] = {
        0x01,
        0x02, 0x06, 0x0A, 0x0E, 0x12, 0x16, 0x1A, 0x1E,
        0x03, 0x07, 0x0B, 0x0F, 0x13, 0x17, 0x1B, 0x1F,
    };
    unsigned flags;
    int      valid_count = 0;

    start();
    bios_test_fs_put("/f", "abc", 3);
    /* 下位 5 ビットのすべての組み合わせ */
    for (flags = 0; flags < 0x20; flags++) {
        int     ok = 0;
        size_t  i;
        int16_t result;
        for (i = 0; i < sizeof valid / sizeof valid[0]; i++) {
            ok |= valid[i] == flags;
        }
        valid_count += ok;
        result = k_open("/dev/null", (uint16_t)flags);
        if (!ok) {
            CHECK_INT(result, -EINVAL);
        } else {
            CHECK_INT(result, 3); /* デバイスでは、作る・空にする・追記を無視する */
            CHECK_INT(k_close(3), 0);
        }
        /* ファイルでも、HostFS に渡す前に同じに断る */
        result = k_open("/f", (uint16_t)flags); /* ある */
        if (!ok) {
            CHECK_INT(result, -EINVAL);
        } else {
            CHECK_INT(result, 3);
            CHECK_INT(k_close(3), 0);
        }
        result = k_open("/m", (uint16_t)flags); /* 無い */
        if (!ok) {
            CHECK_INT(result, -EINVAL);
        } else if ((flags & O_CREATE) != 0) {
            CHECK_INT(result, 3);
            CHECK_INT(k_close(3), 0);
            CHECK_INT(k_unlink("/m"), 0);
        } else {
            CHECK_INT(result, -ENOENT);
        }
    }
    CHECK_INT(valid_count, 17);
    CHECK_INT(bios_test_fs_open_handles(), 0);
    /* ビット 5〜15 が 0 でない */
    CHECK_INT(k_open("/dev/null", O_READ | 0x20), -EINVAL);
    CHECK_INT(k_open("/dev/null", O_READ | 0x0100), -EINVAL);
    CHECK_INT(k_open("/dev/null", O_READ | 0x8000), -EINVAL);
    CHECK_INT(k_open("/dev/null", 0xFFFF), -EINVAL);
    /* パスの解決は、フラグより先 */
    CHECK_INT(k_open("/a\x01", 0xFFFF), -EINVAL);
    {
        char name[80];
        char path[90];
        snprintf(path, sizeof path, "/%s", repeat(name, 'n', 64));
        CHECK_INT(k_open(path, 0), -ENAMETOOLONG);
    }
}

TEST(open_device_direction)
{
    start();
    /* SC-07: デバイスに無い向きは EINVAL */
    CHECK_INT(k_open("/dev/led", O_READ), -EINVAL);
    CHECK_INT(k_open("/dev/led", O_READ | O_WRITE), -EINVAL);
    CHECK_INT(k_open("/dev/dip", O_WRITE), -EINVAL);
    CHECK_INT(k_open("/dev/dip", O_READ | O_WRITE), -EINVAL);
    CHECK_INT(k_open("/dev/dip", O_WRITE | O_CREATE), -EINVAL);
    CHECK_INT(k_open("/dev/led", O_WRITE | O_CREATE | O_TRUNC), 3);
    CHECK_INT(k_open("/dev/led", O_WRITE | O_APPEND), 4);
    CHECK_INT(k_open("/dev/dip", O_READ), 5);
    CHECK_INT(k_open("/dev/null", O_READ | O_WRITE | O_CREATE | O_TRUNC | O_APPEND), 6);
    CHECK_INT(k_open("/dev/tty", O_READ | O_WRITE | O_CREATE), 7);
    CHECK_INT(bios_test_fs_total_calls(), 0);
}

/* ---- `/dev`（4.1 の表の 25 個のます。SC-06）---- */

typedef struct {
    const char *path;
    int16_t     open;    /* O_READ で開く（0 は、開けて FD 3） */
    int16_t     create;  /* O_WRITE | O_CREATE で開く */
    int16_t     stat;    /* 0 は成功（種類は type） */
    uint8_t     type;
    int16_t     unlink;
    int16_t     mkdir;
    int16_t     opendir; /* 0 は、一覧の FD 3 */
} dev_row_t;

static void check_dev_table(void)
{
    static const dev_row_t rows[] = {
        {"/dev", -EISDIR, -EISDIR, 0, LRX_TYPE_DIR, -EISDIR, -EEXIST, 0},
        {"/dev/", -EISDIR, -EISDIR, 0, LRX_TYPE_DIR, -EISDIR, -EEXIST, 0},
        {"/dev/tty", 0, 0, 0, LRX_TYPE_DEV, -EINVAL, -EEXIST, -ENOTDIR},
        {"/dev/null", 0, 0, 0, LRX_TYPE_DEV, -EINVAL, -EEXIST, -ENOTDIR},
        {"/dev/dip", 0, -EINVAL, 0, LRX_TYPE_DEV, -EINVAL, -EEXIST, -ENOTDIR},
        {"/dev/led", -EINVAL, 0, 0, LRX_TYPE_DEV, -EINVAL, -EEXIST, -ENOTDIR},
        {"/dev/tty/x", -ENOTDIR, -ENOTDIR, -ENOTDIR, 0, -ENOTDIR, -ENOTDIR, -ENOTDIR},
        {"/dev/led/x/y", -ENOTDIR, -ENOTDIR, -ENOTDIR, 0, -ENOTDIR, -ENOTDIR, -ENOTDIR},
        {"/dev/foo", -ENOENT, -EINVAL, -ENOENT, 0, -ENOENT, -EINVAL, -ENOENT},
        {"/dev/tt", -ENOENT, -EINVAL, -ENOENT, 0, -ENOENT, -EINVAL, -ENOENT},
        {"/dev/ttyx", -ENOENT, -EINVAL, -ENOENT, 0, -ENOENT, -EINVAL, -ENOENT},
        {"/dev/foo/x", -ENOENT, -ENOENT, -ENOENT, 0, -ENOENT, -ENOENT, -ENOENT},
        /* 正規化の後のパスで決まる */
        {"/home/../dev//null/", 0, 0, 0, LRX_TYPE_DEV, -EINVAL, -EEXIST, -ENOTDIR},
        {"/dev/./tty/..", -EISDIR, -EISDIR, 0, LRX_TYPE_DIR, -EISDIR, -EEXIST, 0},
        /* SC-20: 正しくない UTF-8 の名前は「無い名前」 */
        {"/dev/\xFF", -ENOENT, -EINVAL, -ENOENT, 0, -ENOENT, -EINVAL, -ENOENT},
        {"/\xFF/../dev/null", 0, 0, 0, LRX_TYPE_DEV, -EINVAL, -EEXIST, -ENOTDIR},
    };
    size_t i;

    for (i = 0; i < sizeof rows / sizeof rows[0]; i++) {
        const dev_row_t *row = &rows[i];
        lrx_stat_t       st;
        int16_t          result;

        test_current = row->path;
        result = k_open(row->path, O_READ);
        CHECK_INT(result, row->open == 0 ? 3 : row->open);
        if (result >= 0) {
            CHECK_INT(k_close(3), 0);
        }
        result = k_open(row->path, O_WRITE | O_CREATE);
        CHECK_INT(result, row->create == 0 ? 3 : row->create);
        if (result >= 0) {
            CHECK_INT(k_close(3), 0);
        }
        memset(&st, 0xEE, sizeof st);
        result = k_stat(row->path, &st);
        CHECK_INT(result, row->stat);
        if (result == 0) {
            CHECK_INT(st.type, row->type);
            CHECK_INT(st.size, 0);
        } else {
            CHECK_INT(st.type, 0xEE); /* 失敗したときは、結果の場所を変えない */
        }
        CHECK_INT(k_unlink(row->path), row->unlink);
        CHECK_INT(k_mkdir(row->path), row->mkdir);
        result = k_opendir(row->path);
        CHECK_INT(result, row->opendir == 0 ? 3 : row->opendir);
        if (result >= 0) {
            CHECK_INT(k_closedir(3), 0);
        }
    }
    /* どの操作も、HostFS に何も渡さない */
    CHECK_INT(bios_test_fs_total_calls(), 0);
}

TEST(dev_table)
{
    start();
    check_dev_table();
}

TEST(dev_table_without_storage)
{
    lrx_stat_t st;

    /* HostFS に接続していなくても、`/dev` と `/` の stat は同じに答える（SC-06、要件 BOOT-02） */
    bios_test_reset();
    k_fd_init();
    check_dev_table();
    test_current = "dev_table_without_storage";
    CHECK_INT(k_stat("/", &st), 0);
    CHECK_INT(st.type, LRX_TYPE_DIR);
    CHECK_INT(st.size, 0);
    /* HostFS に渡す操作は EIO */
    CHECK_INT(k_open("/f", O_READ), -EIO);
    CHECK_INT(k_stat("/f", &st), -EIO);
    CHECK_INT(k_stat("/devx", &st), -EIO);
    CHECK_INT(k_mkdir("/d"), -EIO);
    CHECK_INT(k_unlink("/f"), -EIO);
    CHECK_INT(k_opendir("/"), -EIO);
    CHECK_INT(k_open("/", O_READ), -EIO);
    /* 失敗した open と opendir は、FD を使わない */
    CHECK_INT(k_open("/dev/null", O_READ), 3);
}

TEST(dev_listing)
{
    static const char *const names[] = {"dip", "led", "null", "tty"};
    lrx_dirent_t             ent;
    int16_t                  first;
    int16_t                  second;
    int                      i;

    start();
    first = k_opendir("/dev");
    second = k_opendir("/dev/");
    CHECK_INT(first, 3);
    CHECK_INT(second, 4);
    /* 名前のバイト順の 4 件。2 つの FD が、それぞれ先頭から返す */
    for (i = 0; i < 4; i++) {
        memset(&ent, 0xEE, sizeof ent);
        CHECK_INT(k_readdir((uint16_t)first, &ent), 1);
        CHECK(strcmp(ent.name, names[i]) == 0);
        CHECK_INT(ent.type, LRX_TYPE_DEV);
        CHECK_INT(ent.size, 0);
        if (i == 1) {
            CHECK_INT(k_readdir((uint16_t)second, &ent), 1);
            CHECK(strcmp(ent.name, "dip") == 0);
        }
    }
    /* 終わりは 0。その後も 0。結果の場所を変えない */
    memset(&ent, 0xEE, sizeof ent);
    CHECK_INT(k_readdir((uint16_t)first, &ent), 0);
    CHECK_INT(k_readdir((uint16_t)first, &ent), 0);
    CHECK_INT(ent.type, 0xEE);
    CHECK_INT((unsigned char)ent.name[0], 0xEE);
    CHECK_INT(k_readdir((uint16_t)second, &ent), 1);
    CHECK(strcmp(ent.name, "led") == 0);
    CHECK_INT(k_closedir((uint16_t)first), 0);
    CHECK_INT(k_closedir((uint16_t)second), 0);
    CHECK_INT(k_readdir((uint16_t)first, &ent), -EBADF);
    CHECK_INT(bios_test_fs_total_calls(), 0);
}

TEST(dev_io)
{
    uint8_t buf[8];

    start();
    /* /dev/null: 読むといつも EOF、書くと捨てて長さ（4.5） */
    CHECK_INT(k_open("/dev/null", O_READ | O_WRITE), 3);
    CHECK_INT(k_read(3, buf, sizeof buf), 0);
    CHECK_INT(write_text(3, "gone"), 4);
    /* /dev/tty を別に開いても、同じ tty（4.2） */
    CHECK_INT(k_open("/dev/tty", O_WRITE), 4);
    CHECK_INT(write_text(4, "a\n"), 2);
    CHECK_BYTES(bios_test_output(), bios_test_output_length(), "a\r\n");
    /* /dev/led と /dev/dip も、HostFS に何も送らない（SC-06） */
    CHECK_INT(k_open("/dev/led", O_WRITE), 5);
    CHECK_INT(write_text(5, "7\n"), 2);
    CHECK_INT(k_close(5), 0);
    CHECK_INT(k_open("/dev/dip", O_READ), 5);
    CHECK_INT(k_read(5, buf, sizeof buf), 2);
    CHECK_INT(k_close(5), 0);
    CHECK_INT(bios_test_fs_total_calls(), 0);
}

/* ---- /dev/led（4.3。要件 DEV-02。SC-13）---- */

/* /dev/led を書くために開き、FD を返す */
static int16_t led_open(void)
{
    return k_open("/dev/led", O_WRITE);
}

TEST(led_lines)
{
    start();
    CHECK_INT(led_open(), 3);
    CHECK_INT(write_text(3, "7\n"), 2);
    CHECK_INT(bios_test_led(), 7);
    CHECK_INT(bios_test_led_writes(), 1);
    /* 境界: 0・255。先頭の 0 は許す */
    CHECK_INT(write_text(3, "0\n"), 2);
    CHECK_INT(bios_test_led(), 0);
    CHECK_INT(write_text(3, "255\n"), 4);
    CHECK_INT(bios_test_led(), 255);
    CHECK_INT(write_text(3, "007\n"), 4);
    CHECK_INT(bios_test_led(), 7);
    CHECK_INT(write_text(3, "000000255\n"), 10);
    CHECK_INT(bios_test_led(), 255);
    CHECK_INT(bios_test_led_writes(), 5);
    /* 1 つの write に複数の正しい行。最後の行の値が残る */
    CHECK_INT(write_text(3, "1\n2\n3\n"), 6);
    CHECK_INT(bios_test_led(), 3);
    CHECK_INT(bios_test_led_writes(), 8);
    /* 空の行は何もしない */
    CHECK_INT(write_text(3, "\n"), 1);
    CHECK_INT(write_text(3, "\n\n"), 2);
    CHECK_INT(bios_test_led_writes(), 8);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(bios_test_led_writes(), 8);
}

TEST(led_numbers_split_over_writes)
{
    start();
    CHECK_INT(led_open(), 3);
    CHECK_INT(write_text(3, "1"), 1);
    CHECK_INT(write_text(3, "2"), 1);
    CHECK_INT(bios_test_led_writes(), 0);
    CHECK_INT(write_text(3, "8"), 1);
    CHECK_INT(write_text(3, "\n"), 1);
    CHECK_INT(bios_test_led(), 128);
    /* 長さ 0 の write は状態を進めない（SC-04） */
    CHECK_INT(write_text(3, "4"), 1);
    CHECK_INT(k_write(3, (const uint8_t *)"9", 0), 0);
    CHECK_INT(write_text(3, "\n"), 1);
    CHECK_INT(bios_test_led(), 4);
    CHECK_INT(bios_test_led_writes(), 2);
}

TEST(led_error_lines)
{
    static const char *const lines[] = {
        "256\n", "259\n", "260\n", "269\n", "300\n", "2550\n", /* 26 の後の数字は、足す前に誤りになる */
        ":\n", "1:\n", "/\n",                               /* 数字の両隣の文字 */
        "99999\n", "x\n", "-1\n", "+1\n", " 1\n", "1 \n", "1\r\n", "1x\n", "\r\n", "\t\n",
    };
    size_t i;

    start();
    CHECK_INT(led_open(), 3);
    CHECK_INT(write_text(3, "9\n"), 2);
    for (i = 0; i < sizeof lines / sizeof lines[0]; i++) {
        CHECK_INT(write_text(3, lines[i]), -EINVAL);
        CHECK_INT(bios_test_led(), 9); /* LED を変えない */
    }
    CHECK_INT(bios_test_led_writes(), 1);
    /* 誤りは、行を確定した write が返す（その前の write は長さを返す） */
    CHECK_INT(write_text(3, "25"), 2);
    CHECK_INT(write_text(3, "6"), 1);
    CHECK_INT(write_text(3, "1"), 1); /* 誤りの後の数字は数えない */
    CHECK_INT(write_text(3, "\n"), -EINVAL);
    CHECK_INT(write_text(3, "x"), 1);
    CHECK_INT(write_text(3, "\n"), -EINVAL);
    /* EINVAL の後も、続けて書ける（行の先頭から） */
    CHECK_INT(write_text(3, "8\n"), 2);
    CHECK_INT(bios_test_led(), 8);
    CHECK_INT(bios_test_led_writes(), 2);
}

TEST(led_stops_at_the_first_error_line)
{
    start();
    CHECK_INT(led_open(), 3);
    /* 誤りの行より前の行は出て、後の行は処理しない */
    CHECK_INT(write_text(3, "5\nx\n7\n"), -EINVAL);
    CHECK_INT(bios_test_led(), 5);
    CHECK_INT(bios_test_led_writes(), 1);
    /* 状態は初めに戻っている: 続けて 7 と LF を書くと 7 */
    CHECK_INT(write_text(3, "7\n"), 2);
    CHECK_INT(bios_test_led(), 7);
    /* 処理しなかった残りは、状態に残らない（close で 9 を確定しない） */
    CHECK_INT(write_text(3, "x\n9"), -EINVAL);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(bios_test_led(), 7);
    CHECK_INT(bios_test_led_writes(), 2);
}

TEST(led_every_split_of_one_sequence)
{
    /* 5・LF・x・LF・7・LF を、5 つの境のどこで分けても、最初の EINVAL で書くのをやめれば LED は 5（32 通り） */
    static const char text[] = "5\nx\n7\n";
    unsigned          mask;

    for (mask = 0; mask < 32u; mask++) {
        uint16_t start_at = 0;
        uint16_t end;
        int16_t  result = 0;

        start();
        CHECK_INT(led_open(), 3);
        CHECK_INT(write_text(3, "99\n"), 3);
        for (end = 1; end <= 6 && result >= 0; end++) {
            if (end == 6 || ((mask >> (end - 1)) & 1u) != 0) {
                result = k_write(3, (const uint8_t *)text + start_at, (uint16_t)(end - start_at));
                if (result >= 0) {
                    CHECK_INT(result, end - start_at);
                }
                start_at = end;
            }
        }
        CHECK_INT(result, -EINVAL);
        CHECK_INT(bios_test_led(), 5);
        CHECK_INT(bios_test_led_writes(), 2);
        CHECK_INT(k_close(3), 0);
        CHECK_INT(bios_test_led(), 5);
    }
}

TEST(led_close_ends_the_last_line)
{
    start();
    /* 何も書いていなければ、何もしない */
    CHECK_INT(led_open(), 3);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(bios_test_led_writes(), 0);
    /* LF の無い正しい行は、close で出る */
    CHECK_INT(led_open(), 3);
    CHECK_INT(write_text(3, "42"), 2);
    CHECK_INT(bios_test_led_writes(), 0);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(bios_test_led(), 42);
    CHECK_INT(bios_test_led_writes(), 1);
    /* LF で終えた後の close は、何もしない */
    CHECK_INT(led_open(), 3);
    CHECK_INT(write_text(3, "4\n"), 2);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(bios_test_led(), 4);
    CHECK_INT(bios_test_led_writes(), 2);
    /* 誤りの行は EINVAL。LED を変えず、FD は空く（SC-17） */
    CHECK_INT(led_open(), 3);
    CHECK_INT(write_text(3, "300"), 3);
    CHECK_INT(k_close(3), -EINVAL);
    CHECK_INT(write_text(3, "1\n"), -EBADF);
    CHECK_INT(led_open(), 3);
    CHECK_INT(write_text(3, "x"), 1);
    CHECK_INT(k_close(3), -EINVAL);
    CHECK_INT(led_open(), 3);
    CHECK_INT(write_text(3, "1 "), 2);
    CHECK_INT(k_close(3), -EINVAL);
    CHECK_INT(bios_test_led(), 4);
    CHECK_INT(bios_test_led_writes(), 2);
    /* 開き直すと、状態は初めから（前の FD の書きかけを引き継がない） */
    CHECK_INT(led_open(), 3);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(bios_test_led_writes(), 2);
}

TEST(led_state_is_per_fd)
{
    start();
    CHECK_INT(led_open(), 3);
    CHECK_INT(led_open(), 4);
    CHECK_INT(write_text(3, "1"), 1);
    CHECK_INT(write_text(4, "2\n"), 2);
    CHECK_INT(bios_test_led(), 2);
    CHECK_INT(write_text(4, "x"), 1);
    CHECK_INT(write_text(3, "\n"), 1); /* FD 4 の誤りは、FD 3 の行に関わらない */
    CHECK_INT(bios_test_led(), 1);
    CHECK_INT(k_close(4), -EINVAL);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(bios_test_led(), 1);
    CHECK_INT(bios_test_led_writes(), 2);
}

/* ---- /dev/dip（4.4。要件 DEV-03）---- */

/*
 * fd を、len バイト（1〜8）ずつ、終わり（0）まで読み、text（DIP_TEXT バイト）に NUL で終えて置く。読めた回数を返す。
 * 終わらないときも 8 回で止める（text の外に書かない）。
 */
#define DIP_TEXT 72
static int dip_read_all(uint16_t fd, uint16_t len, char *text)
{
    uint8_t chunk[8];
    int     reads = 0;
    size_t  used = 0;
    int16_t result = 0;
    CHECK(len >= 1 && len <= sizeof chunk);
    while (reads < 8 && (result = k_read(fd, chunk, len)) > 0) {
        CHECK(result <= (int16_t)len);
        memcpy(text + used, chunk, (size_t)result);
        used += (size_t)result;
        reads++;
    }
    CHECK_INT(result, 0);
    text[used] = 0;
    return reads;
}

TEST(dip_values)
{
    static const struct {
        uint8_t     value;
        const char *text;
    } cases[] = {
        {0, "0\n"},     {9, "9\n"},     {10, "10\n"},   {42, "42\n"},   {99, "99\n"},
        {100, "100\n"}, {105, "105\n"}, {250, "250\n"}, {255, "255\n"},
    };
    char   text[DIP_TEXT];
    size_t i;

    start();
    for (i = 0; i < sizeof cases / sizeof cases[0]; i++) {
        bios_test_set_dip(cases[i].value);
        CHECK_INT(k_open("/dev/dip", O_READ), 3);
        CHECK_INT(dip_read_all(3, 8, text), 1);
        CHECK(strcmp(text, cases[i].text) == 0);
        CHECK_INT(k_close(3), 0);
    }
}

TEST(dip_short_reads)
{
    char text[DIP_TEXT];

    start();
    /* 1 バイトずつでも、全部を受け取れる。その後は EOF のまま */
    bios_test_set_dip(255);
    CHECK_INT(k_open("/dev/dip", O_READ), 3);
    CHECK_INT(dip_read_all(3, 1, text), 4);
    CHECK(strcmp(text, "255\n") == 0);
    CHECK_INT(k_read(3, (uint8_t *)text, 8), 0);
    CHECK_INT(k_close(3), 0);
    /* 最初の read で値を決める: 途中でスイッチを変えても、残りは決めた値のもの */
    bios_test_set_dip(123);
    CHECK_INT(k_open("/dev/dip", O_READ), 3);
    CHECK_INT(k_read(3, (uint8_t *)text, 2), 2);
    CHECK(memcmp(text, "12", 2) == 0);
    bios_test_set_dip(7);
    CHECK_INT(k_read(3, (uint8_t *)text, 8), 2);
    CHECK(memcmp(text, "3\n", 2) == 0);
    CHECK_INT(k_close(3), 0);
}

TEST(dip_zero_length_and_reopen)
{
    char text[DIP_TEXT];

    start();
    /* 長さ 0 の read は、値を読まない（SC-04） */
    bios_test_set_dip(1);
    CHECK_INT(k_open("/dev/dip", O_READ), 3);
    CHECK_INT(k_read(3, (uint8_t *)text, 0), 0);
    bios_test_set_dip(2);
    CHECK_INT(dip_read_all(3, 8, text), 1);
    CHECK(strcmp(text, "2\n") == 0);
    /* 読み終えた FD は、スイッチを変えても EOF。開き直すと読み直す */
    bios_test_set_dip(3);
    CHECK_INT(k_read(3, (uint8_t *)text, 8), 0);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(k_open("/dev/dip", O_READ), 3);
    CHECK_INT(dip_read_all(3, 8, text), 1);
    CHECK(strcmp(text, "3\n") == 0);
    CHECK_INT(k_close(3), 0);
}

TEST(dip_state_is_per_fd)
{
    char text[DIP_TEXT];

    start();
    bios_test_set_dip(64);
    CHECK_INT(k_open("/dev/dip", O_READ), 3);
    CHECK_INT(k_open("/dev/dip", O_READ), 4);
    CHECK_INT(k_read(3, (uint8_t *)text, 1), 1);
    bios_test_set_dip(32);
    CHECK_INT(dip_read_all(4, 8, text), 1);
    CHECK(strcmp(text, "32\n") == 0);
    CHECK_INT(dip_read_all(3, 8, text), 1);
    CHECK(strcmp(text, "4\n") == 0);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(k_close(4), 0);
}

/* ---- ファイルとディレクトリ（HostFS に渡す操作）---- */

TEST(file_round_trip)
{
    uint8_t        data[256];
    uint8_t        buf[300];
    const uint8_t *stored;
    size_t         length = 0;
    lrx_stat_t     st;
    int            i;

    start();
    for (i = 0; i < 256; i++) {
        data[i] = (uint8_t)i; /* バイナリ（要件 FS-04） */
    }
    CHECK_INT(k_open("/f", O_WRITE | O_CREATE), 3);
    CHECK_INT(k_write(3, data, 256), 256);
    CHECK_INT(k_close(3), 0);
    stored = bios_test_fs_get("/f", &length);
    CHECK(stored != NULL && length == 256 && memcmp(stored, data, 256) == 0);
    CHECK_INT(k_stat("/f", &st), 0);
    CHECK_INT(st.type, LRX_TYPE_FILE);
    CHECK_INT(st.size, 256);
    CHECK_INT(k_open("f", O_READ), 3); /* 相対パス（カレントディレクトリは /） */
    CHECK_INT(k_read(3, buf, sizeof buf), 256);
    CHECK(memcmp(buf, data, 256) == 0);
    CHECK_INT(k_read(3, buf, sizeof buf), 0); /* ファイルの終わり */
    CHECK_INT(k_close(3), 0);
    /* 追記と空にする */
    CHECK_INT(k_open("/f", O_WRITE | O_APPEND), 3);
    CHECK_INT(write_text(3, "end"), 3);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(k_stat("/f", &st), 0);
    CHECK_INT(st.size, 259);
    CHECK_INT(k_open("/f", O_WRITE | O_TRUNC), 3);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(k_stat("/f", &st), 0);
    CHECK_INT(st.size, 0);
    /* HostFS の誤りは、そのまま返る */
    CHECK_INT(k_open("/missing", O_READ), -ENOENT);
    CHECK_INT(k_open("/f/x", O_READ), -ENOTDIR);
    CHECK_INT(k_open("/", O_READ), -EISDIR);
    CHECK_INT(k_open("/f", O_READ), 3);
    CHECK_INT(k_open("/f", O_WRITE), -EBUSY); /* 書き手は 1 つだけ（要件 FS-09） */
    CHECK_INT(k_open("/f", O_READ), 4);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(k_close(4), 0);
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

TEST(file_short_io)
{
    uint8_t    data[100];
    uint8_t    buf[100];
    lrx_stat_t st;

    start();
    memset(data, 'x', sizeof data);
    /* 短い読み書き: BIOS が返した長さを、そのまま返す */
    bios_test_fs_set_chunk(30);
    CHECK_INT(k_open("/f", O_WRITE | O_CREATE), 3);
    CHECK_INT(k_write(3, data, 100), 30);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(k_open("/f", O_READ), 3);
    CHECK_INT(k_read(3, buf, 100), 30);
    CHECK_INT(k_close(3), 0);
    bios_test_fs_set_chunk(0);
    /* 容量の上限: 書けた分の長さ、次は ENOSPC（要件 FS-06） */
    bios_test_fs_set_capacity(50);
    CHECK_INT(k_open("/g", O_WRITE | O_CREATE), 3);
    CHECK_INT(k_write(3, data, 100), 20);
    CHECK_INT(k_write(3, data, 1), -ENOSPC);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(k_stat("/g", &st), 0);
    CHECK_INT(st.size, 20);
}

TEST(directories)
{
    lrx_dirent_t ent;
    lrx_stat_t   st;
    int16_t      fd;

    start();
    CHECK_INT(k_mkdir("/home"), 0);
    CHECK_INT(k_mkdir("/home"), -EEXIST);
    CHECK_INT(k_mkdir("/no/dir"), -ENOENT);
    CHECK_INT(k_stat("/home", &st), 0);
    CHECK_INT(st.type, LRX_TYPE_DIR);
    CHECK_INT(st.size, 0);
    bios_test_fs_put("/home/b", "bb", 2);
    bios_test_fs_put("/home/a", "a", 1);
    CHECK_INT(k_unlink("/home"), -EISDIR);
    /* 相対パスは、カレントディレクトリから（cd は Step 4。ここでは直接置く） */
    strcpy(path_cwd, "/home");
    CHECK_INT(k_open("c", O_WRITE | O_CREATE), 3);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(bios_test_fs_type("/home/c"), BIOS_TYPE_FILE);
    CHECK_INT(k_stat("../home/./a", &st), 0);
    CHECK_INT(st.size, 1);
    /* 一覧: 開いた時点の中身を、名前のバイト順に。BIOS の結果を写さずに受け取る（BD-09） */
    fd = k_opendir(".");
    CHECK_INT(fd, 3);
    CHECK_INT(k_unlink("c"), 0);
    memset(&ent, 0xEE, sizeof ent);
    CHECK_INT(k_readdir(3, &ent), 1);
    CHECK(strcmp(ent.name, "a") == 0 && ent.type == LRX_TYPE_FILE && ent.size == 1);
    CHECK_INT(k_readdir(3, &ent), 1);
    CHECK(strcmp(ent.name, "b") == 0 && ent.size == 2);
    CHECK_INT(k_readdir(3, &ent), 1);
    CHECK(strcmp(ent.name, "c") == 0 && ent.size == 0);
    memset(&ent, 0xEE, sizeof ent);
    CHECK_INT(k_readdir(3, &ent), 0);
    CHECK_INT(ent.type, 0xEE);
    CHECK_INT(k_closedir(3), 0);
    CHECK_INT(bios_test_fs_type("/home/c"), 0);
    /* ルートの一覧には、HostFS の /dev が出る（要件 DEV-01） */
    CHECK_INT(k_opendir("/"), 3);
    CHECK_INT(k_readdir(3, &ent), 1);
    CHECK(strcmp(ent.name, "dev") == 0 && ent.type == LRX_TYPE_DIR);
    CHECK_INT(k_readdir(3, &ent), 1);
    CHECK(strcmp(ent.name, "home") == 0);
    CHECK_INT(k_readdir(3, &ent), 0);
    CHECK_INT(k_closedir(3), 0);
    CHECK_INT(k_opendir("/home/a"), -ENOTDIR);
    CHECK_INT(k_opendir("/nothing"), -ENOENT);
    /* `/` の stat は、HostFS に聞かない（SC-06）。`/devx` は普通のパス */
    {
        int before = bios_test_fs_calls(BIOS_TEST_FS_STAT);
        CHECK_INT(k_stat("/", &st), 0);
        CHECK_INT(k_stat("/home/..", &st), 0);
        CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_STAT), before);
        memset(&st, 0xEE, sizeof st);
        CHECK_INT(k_stat("/devx", &st), -ENOENT);
        CHECK_INT(st.type, 0xEE);
        CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_STAT), before + 1);
    }
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

/* 空いている最小の FD は 0 のこともある（docs/syscall.md の 3.2 の「FD は 0〜7」。open と opendir の成功の値） */
TEST(fd_0_is_a_normal_fd)
{
    lrx_dirent_t ent;

    start();
    bios_test_fs_put("/f", "x", 1);
    CHECK_INT(k_close(0), 0);
    CHECK_INT(k_opendir("/"), 0);
    CHECK_INT(k_readdir(0, &ent), 1);
    CHECK(strcmp(ent.name, "dev") == 0);
    CHECK_INT(k_closedir(0), 0);
    CHECK_INT(k_opendir("/dev"), 0);
    CHECK_INT(k_readdir(0, &ent), 1);
    CHECK(strcmp(ent.name, "dip") == 0);
    CHECK_INT(k_closedir(0), 0);
    CHECK_INT(k_open("/f", O_READ), 0);
    CHECK_INT(k_close(0), 0);
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

/* ---- SC-17: close と closedir は、下の層のエラーでも FD を空ける ---- */

TEST(close_frees_fd)
{
    start();
    bios_test_fs_put("/f", "x", 1);
    CHECK_INT(k_open("/f", O_READ), 3);
    bios_test_fs_inject(BIOS_TEST_FS_CLOSE, 0, -EIO);
    CHECK_INT(k_close(3), -EIO);
    CHECK_INT(k_close(3), -EBADF); /* FD はもう空き */
    CHECK_INT(bios_test_fs_open_handles(), 1); /* HostFS の側にハンドルが残る（SC-17 の例外） */
    CHECK_INT(k_open("/dev/null", O_READ), 3); /* 空いた FD は、次の open で使える */
    CHECK_INT(k_close(3), 0);

    CHECK_INT(k_open("/f", O_READ), 3);
    bios_test_fs_inject(BIOS_TEST_FS_CLOSE, 0, -EBADF);
    CHECK_INT(k_close(3), -EBADF);
    CHECK_INT(k_open("/dev/null", O_READ), 3);
    CHECK_INT(k_close(3), 0);

    CHECK_INT(k_opendir("/"), 3);
    bios_test_fs_inject(BIOS_TEST_FS_CLOSEDIR, 0, -EIO);
    CHECK_INT(k_closedir(3), -EIO);
    CHECK_INT(k_closedir(3), -EBADF);
    CHECK_INT(k_opendir("/dev"), 3);
    CHECK_INT(k_closedir(3), 0);

    /* 失敗した open と opendir は、FD を使わない */
    bios_test_fs_inject(BIOS_TEST_FS_OPEN, 0, -EMFILE);
    CHECK_INT(k_open("/f", O_READ), -EMFILE);
    bios_test_fs_inject(BIOS_TEST_FS_OPENDIR, 0, -EIO);
    CHECK_INT(k_opendir("/"), -EIO);
    CHECK_INT(k_open("/dev/null", O_READ), 3);
}

/*
 * SC-17 の例外: CLOSE が EIO で終わると、HostFS にハンドルが残り、同じファイルの操作を止める（要件 FS-09）。
 * 読み手なら読む open だけが通り、書き手なら、どれも EBUSY。次の起動の接続（RESET）で、どちらも閉じる。
 */
TEST(leftover_handles_after_a_failed_close)
{
    uint16_t             version;
    uint8_t              buf[4];
    size_t               length;
    const unsigned char *stored;

    start();
    bios_test_fs_put("/r", "rrr", 3);
    bios_test_fs_put("/w", "www", 3);
    /* 読み手が残る */
    CHECK_INT(k_open("/r", O_READ), 3);
    bios_test_fs_inject(BIOS_TEST_FS_CLOSE, 0, -EIO);
    CHECK_INT(k_close(3), -EIO);
    CHECK_INT(k_open("/r", O_READ), 3);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(k_open("/r", O_WRITE), -EBUSY);
    CHECK_INT(k_open("/r", O_READ | O_WRITE), -EBUSY);
    CHECK_INT(k_open("/r", O_WRITE | O_APPEND), -EBUSY);
    CHECK_INT(k_unlink("/r"), -EBUSY);
    /* 書き手が残る */
    CHECK_INT(k_open("/w", O_WRITE), 3);
    CHECK_INT(write_text(3, "W"), 1);
    bios_test_fs_inject(BIOS_TEST_FS_CLOSE, 0, -EIO);
    CHECK_INT(k_close(3), -EIO);
    CHECK_INT(k_open("/w", O_READ), -EBUSY);
    CHECK_INT(k_open("/w", O_WRITE), -EBUSY);
    CHECK_INT(k_open("/w", O_WRITE | O_CREATE | O_TRUNC), -EBUSY);
    CHECK_INT(k_unlink("/w"), -EBUSY);
    CHECK_INT(bios_test_fs_open_handles(), 2);
    /* 起動のやり直し（kmain と同じ順: 接続 → FD の初期化）。ハンドルは閉じ、中身は残る */
    CHECK_INT(bios_fs_connect(&version), 0);
    k_fd_init();
    CHECK_INT(bios_test_fs_open_handles(), 0);
    CHECK_INT(k_open("/w", O_READ), 3);
    CHECK_INT(k_read(3, buf, 4), 3);
    CHECK(memcmp(buf, "Www", 3) == 0);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(k_open("/r", O_WRITE), 3);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(k_unlink("/r"), 0);
    CHECK_INT(k_unlink("/w"), 0);
    stored = bios_test_fs_get("/w", &length);
    CHECK(stored == NULL);
}

/* 書けなかった追記は、位置を変えない（失敗したコマンドは、ハンドルの表を変えない。hostfs-protocol.md 4.0） */
TEST(failed_append_keeps_the_position)
{
    uint8_t              buf[4];
    size_t               length;
    const unsigned char *stored;

    start();
    bios_test_fs_put("/f", "abc", 3);
    bios_test_fs_set_capacity(3);
    CHECK_INT(k_open("/f", O_READ | O_WRITE | O_APPEND), 3);
    CHECK_INT(write_text(3, "d"), -ENOSPC);
    CHECK_INT(k_read(3, buf, 1), 1); /* 位置は 0 のまま */
    CHECK_INT(buf[0], 'a');
    bios_test_fs_set_capacity(4);
    CHECK_INT(write_text(3, "d"), 1); /* 末尾に書き、位置は末尾の後へ */
    CHECK_INT(k_read(3, buf, 1), 0);
    CHECK_INT(k_close(3), 0);
    stored = bios_test_fs_get("/f", &length);
    CHECK(stored != NULL && length == 4 && memcmp(stored, "abcd", 4) == 0);
}

TEST(errors_pass_through)
{
    uint8_t      buf[4];
    lrx_dirent_t ent;

    start();
    bios_test_fs_put("/f", "data", 4);
    /* BIOS が返したエラーを、そのまま返す（3 章の各表の「そのほか」の行） */
    CHECK_INT(k_open("/f", O_READ), 3);
    bios_test_fs_inject(BIOS_TEST_FS_READ, 0, -EIO);
    CHECK_INT(k_read(3, buf, 4), -EIO);
    CHECK_INT(k_read(3, buf, 4), 4);
    CHECK_INT(k_close(3), 0);
    CHECK_INT(k_opendir("/"), 3);
    bios_test_fs_inject(BIOS_TEST_FS_READDIR, 0, -EIO);
    memset(&ent, 0xEE, sizeof ent);
    CHECK_INT(k_readdir(3, &ent), -EIO);
    CHECK_INT(ent.type, 0xEE);
    CHECK_INT(k_closedir(3), 0);
    bios_test_fs_inject(BIOS_TEST_FS_UNLINK, 0, -EBUSY);
    CHECK_INT(k_unlink("/f"), -EBUSY);
    bios_test_fs_inject(BIOS_TEST_FS_MKDIR, 0, -ENOSPC);
    CHECK_INT(k_mkdir("/d"), -ENOSPC);
}

int main(void)
{
    RUN(types);
    RUN(resolve_basic);
    RUN(resolve_relative);
    RUN(resolve_control);
    RUN(resolve_lengths);
    RUN(resolve_utf8);
    RUN(fd_initial);
    RUN(fd_lowest_and_emfile);
    RUN(fd_reopen_standard);
    RUN(fd_ebadf);
    RUN(read_write_order);
    RUN(open_flags);
    RUN(open_device_direction);
    RUN(dev_table);
    RUN(dev_table_without_storage);
    RUN(dev_listing);
    RUN(dev_io);
    RUN(led_lines);
    RUN(led_numbers_split_over_writes);
    RUN(led_error_lines);
    RUN(led_stops_at_the_first_error_line);
    RUN(led_every_split_of_one_sequence);
    RUN(led_close_ends_the_last_line);
    RUN(led_state_is_per_fd);
    RUN(dip_values);
    RUN(dip_short_reads);
    RUN(dip_zero_length_and_reopen);
    RUN(dip_state_is_per_fd);
    RUN(file_round_trip);
    RUN(file_short_io);
    RUN(directories);
    RUN(fd_0_is_a_normal_fd);
    RUN(close_frees_fd);
    RUN(leftover_handles_after_a_failed_close);
    RUN(failed_append_keeps_the_position);
    RUN(errors_pass_through);
    return test_finish("test_fs");
}
