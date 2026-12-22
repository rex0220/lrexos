/* SPDX-License-Identifier: MIT */
/*
 * でたらめな入力のテスト（docs/architecture.md の AD-39。要件 TST-02 の 4、ERR-05、MEM-06）。
 *
 * 決まった種の乱数で、行・パス・LRX・システムコール・HostFS の誤りを大量に作って与え、どの入力でも成り立つ
 * 決まりだけを確かめる（何度動かしても、同じ入力になる）。1 つずつの値と誤りの順は、ほかのテストが確かめる。
 * 配列の外の読み書きは、make test-host-san（ASan と UBSan）で動かしたときに見つかる。
 */
#include <lrexos/bios.h>
#include <lrexos/errno.h>
#include <lrexos/lrx.h>
#include <lrexos/syscall.h>
#include <lrexos/types.h>

#include "../../kernel/kernel.h"
#include "../../shell/shell.h"
#include "bios_test.h"
#include "test.h"

/* ---- 乱数（xorshift32。種は、テストごとに決まった値）---- */

static uint32_t random_state;

static uint32_t random_bits(void)
{
    random_state ^= random_state << 13;
    random_state ^= random_state >> 17;
    random_state ^= random_state << 5;
    return random_state;
}

/* 0 から count - 1 までの 1 つ */
static size_t pick(size_t count)
{
    return (size_t)(random_bits() % (uint32_t)count);
}

#define PICK(table) ((table)[pick(sizeof(table) / sizeof(table)[0])])

/* 確かめる数を増やしすぎないように、1 つの入力の決まりをまとめて見る。外れたら、入力の番号を出して 1 つと数える。 */
#define CHECK_CASE(number, condition)                       \
    do {                                                    \
        if (!(condition)) {                                 \
            printf("random case %ld: ", (long)(number));    \
            CHECK(condition);                               \
            return;                                         \
        }                                                   \
    } while (0)

/* ---- 行の解析（shell/parse.c）---- */

/* text が line（大きさ size）の中を指し、その中で NUL で終わるか */
static int inside(const char *text, const char *line, size_t size)
{
    return text >= line && text < line + size && memchr(text, 0, size - (size_t)(text - line)) != NULL;
}

static int command_is_sound(const shell_command_t *command, const char *line, size_t size)
{
    uint8_t index;

    if (command->argc > K_ARG_MAX || command->argv[command->argc] != NULL || command->stages == 0 ||
        command->stage_start[0] != 0) {
        return 0;
    }
    for (index = 0; index < command->argc; index++) {
        if (!inside(command->argv[index], line, size)) {
            return 0;
        }
    }
    /* どの段にも、コマンドがある（空の行だけは、段が 1 つで引数が無い） */
    if (command->argc == 0) {
        return command->stages == 1 && command->input == NULL && command->output == NULL;
    }
    for (index = 0; index < command->stages; index++) {
        uint8_t end = index + 1 < command->stages ? command->stage_start[index + 1] : command->argc;
        if (command->stage_start[index] >= end) {
            return 0;
        }
    }
    return (command->input == NULL || inside(command->input, line, size)) &&
           (command->output == NULL || inside(command->output, line, size));
}

TEST(lines)
{
    static const char symbols[] = "<>||\"'  \t/.-a";
    long              number;
    long              accepted = 0;

    random_state = 0x4C726578u;
    for (number = 0; number < 200000; number++) {
        static char            line[K_LINE_MAX + 1];
        static shell_command_t command;
        size_t                 length = pick(4) == 0 ? pick(K_LINE_MAX + 1) : pick(24);
        size_t                 index;
        uint8_t                result;

        memset(line, 'x', sizeof line);
        for (index = 0; index < length; index++) {
            line[index] = pick(8) == 0 ? (char)(1 + pick(255)) : symbols[pick(sizeof symbols - 1)];
        }
        line[length] = '\0';
        result = parse_line(line, &command);
        CHECK_CASE(number, result <= PARSE_MISSING_COMMAND);
        if (result == PARSE_OK) {
            accepted++;
            CHECK_CASE(number, command_is_sound(&command, line, length + 1));
        }
    }
    CHECK(accepted > 10000 && accepted < 190000); /* 通る行と断る行の、両方を試した */
}

/* ---- パス（fs/path.c）---- */

/* 正規化した絶対パスか（docs/syscall.md の 1.5） */
static int path_is_normal(const char *path)
{
    const char *name = path + 1;

    if (path[0] != '/' || strlen(path) > LRX_PATH_MAX) {
        return 0;
    }
    if (*name == '\0') {
        return 1; /* ルート */
    }
    for (;;) {
        size_t length = strcspn(name, "/");
        size_t index;
        if (length == 0 || length > LRX_NAME_MAX || (length == 1 && name[0] == '.') ||
            (length == 2 && name[0] == '.' && name[1] == '.')) {
            return 0;
        }
        for (index = 0; index < length; index++) {
            uint8_t c = (uint8_t)name[index];
            if (c < 0x20 || c == 0x7F) {
                return 0;
            }
        }
        if (name[length] == '\0') {
            return 1;
        }
        name += length + 1;
    }
}

TEST(paths)
{
    long number;
    long accepted = 0;

    random_state = 0x50617468u;
    strcpy(path_cwd, "/");
    for (number = 0; number < 100000; number++) {
        char    path[2 * K_PATH_SIZE];
        char    first[K_PATH_SIZE];
        size_t  length = pick(3) == 0 ? pick(sizeof path) : pick(20);
        size_t  index;
        int16_t result;

        for (index = 0; index < length; index++) {
            size_t kind = pick(200);
            path[index] = kind == 0 ? (char)(1 + pick(255)) : kind < 40 ? '/' : kind < 80 ? '.' : 'n';
        }
        path[length] = '\0';
        result = path_resolve(path);
        if (result < 0) {
            CHECK_CASE(number, result == -ENOENT || result == -EINVAL || result == -ENAMETOOLONG);
            CHECK_CASE(number, (result == -ENOENT) == (length == 0));
            continue;
        }
        accepted++;
        CHECK_CASE(number, (size_t)result == strlen(path_buf) && path_is_normal(path_buf));
        /* 正規化したパスは、もう一度解決しても変わらない */
        strcpy(first, path_buf);
        CHECK_CASE(number, path_resolve(first) == result && strcmp(first, path_buf) == 0);
        if (pick(4) == 0) {
            strcpy(path_cwd, first); /* 次からの相対パスのもと */
        }
    }
    CHECK(accepted > 10000);
    strcpy(path_cwd, "/");
}

/* ---- LRX（kernel/program.c）---- */

#define LRX_FILE_MAX (LRX_HEADER_SIZE + 0xFFFFu)

static int app_calls;

static uint16_t app_nothing(uint16_t argc, uint16_t argv)
{
    (void)argc;
    (void)argv;
    app_calls++;
    return 0;
}

static uint32_t field(const uint8_t *header, unsigned int offset)
{
    return header[offset] | ((uint32_t)header[offset + 1] << 8);
}

static void put_field(uint8_t *header, unsigned int offset, uint32_t value)
{
    header[offset] = (uint8_t)value;
    header[offset + 1] = (uint8_t)(value >> 8);
}

/* docs/executable-format.md の 5 章の順 5〜16 を、32 ビットの式でそのまま書いたもの（ローダーと別に書く） */
static int16_t expected_result(const uint8_t *file, size_t size)
{
    static const uint8_t start[8] = {'L', 'R', 'X', 0x1A, 1, 1, 1, 0};
    static const uint8_t zeros[14] = {0};
    uint32_t             image;
    uint32_t             entry;

    if (size < 32 || memcmp(file, start, 8) != 0 || memcmp(file + 18, zeros, 14) != 0) {
        return -ENOEXEC;
    }
    image = field(file, 12);
    entry = field(file, 10);
    if (field(file, 8) != 0x0100 || size != 32 + image || entry < 0x0100 || entry >= 0x0100 + image || field(file, 16) < 64) {
        return -ENOEXEC;
    }
    return 0x0100 + image + field(file, 14) + field(file, 16) > 0x9F00 ? -ENOMEM : 0;
}

TEST(programs)
{
    static const uint32_t edges[] = {0, 1, 15, 16, 63, 64, 65, 0x00FF, 0x0100, 0x0101, 0x0110, 0x9DFF, 0x9E00, 0x9EFF, 0x9F00, 0xFFFF};
    static uint8_t        file[LRX_FILE_MAX];
    static char          *args[] = {"x", NULL};
    long                  number;
    long                  results[3] = {0, 0, 0}; /* 動いた・ENOEXEC・ENOMEM */

    random_state = 0x4C52581Au;
    for (number = 0; number < 6000; number++) {
        size_t  size;
        size_t  changes = pick(4);
        int16_t expected;
        int16_t result;

        /* 正しいヘッダから始めて、0〜3 か所を変える */
        memset(file, 0, LRX_HEADER_SIZE);
        memcpy(file, "LRX\x1A\x01\x01\x01", 7);
        put_field(file, LRX_OFF_LOAD, 0x0100);
        put_field(file, LRX_OFF_IMAGE_SIZE, pick(2) == 0 ? 1 + pick(64) : 1 + pick(0x9DC0));
        put_field(file, LRX_OFF_ENTRY, 0x0100 + pick(field(file, LRX_OFF_IMAGE_SIZE)));
        put_field(file, LRX_OFF_BSS_SIZE, pick(64));
        put_field(file, LRX_OFF_STACK_SIZE, 64);
        while (changes-- != 0) {
            if (pick(3) == 0) {
                size_t at = pick(LRX_HEADER_SIZE);
                file[at] = (uint8_t)random_bits();
            } else {
                unsigned int at = (unsigned int)(LRX_OFF_LOAD + 2 * pick(5));
                put_field(file, at, pick(2) == 0 ? PICK(edges) : random_bits() & 0xFFFFu);
            }
        }
        if (pick(4) == 0) { /* 大きさの和が、上限のちょうど・1 つ超え・1 つ手前 */
            uint32_t used = field(file, LRX_OFF_IMAGE_SIZE) + field(file, LRX_OFF_STACK_SIZE);
            if (used <= 0x9E00) {
                put_field(file, LRX_OFF_BSS_SIZE, 0x9E00 - used + pick(3) - 1);
            }
        }
        size = LRX_HEADER_SIZE + field(file, LRX_OFF_IMAGE_SIZE);
        if (pick(8) == 0) {
            size = pick(2) == 0 ? pick(40) : size - 1 + pick(3); /* 途中で切れた・1 バイト違うファイル */
        }
        size = size > LRX_FILE_MAX ? LRX_FILE_MAX : size;

        bios_test_reset();
        bios_test_set_storage(0, 1);
        bios_test_set_app(app_nothing);
        tty_init();
        k_fd_init();
        bios_test_fs_put("/x", file, size);
        app_calls = 0;
        expected = expected_result(file, size);
        result = program_run("/x", 1, args);
        CHECK_CASE(number, result == expected);
        CHECK_CASE(number, app_calls == (expected == 0));
        CHECK_CASE(number, bios_test_fs_open_handles() == 0);
        CHECK_CASE(number, k_open("/dev/null", O_READ) == 3); /* 読み込みの FD が残っていない */
        results[expected == 0 ? 0 : expected == -ENOEXEC ? 1 : 2]++;
    }
    CHECK(results[0] > 1000 && results[1] > 1000 && results[2] > 300);
}

/* ---- システムコール（kernel/syscall.c）---- */

#define BLOCK 0x0200u

static int one_call(uint16_t block)
{
    switch (setjmp(bios_test_return)) {
    case 0:
        return syscall_dispatch(block);
    default:
        return -ENOSYS; /* tty の入力を待った（/dev/tty を開いて読んだ）。ここでは、断られたのと同じに扱う */
    }
}

/* その呼び出しの index 番目の引数として、もっともらしい値（名前の番地・FD・バッファの番地・長さ・open のフラグ） */
static uint16_t usual_argument(uint8_t call, size_t index)
{
    int takes_fd = call == LRX_SYS_CLOSE || call == LRX_SYS_READ || call == LRX_SYS_WRITE || call == LRX_SYS_READDIR ||
                   call == LRX_SYS_CLOSEDIR;

    switch (index) {
    case 0:
        return takes_fd ? (uint16_t)pick(9) : (uint16_t)(0x0300u + 0x20u * pick(4));
    case 1:
        return call == LRX_SYS_OPEN ? (uint16_t)pick(0x20) : (uint16_t)(0x0400u + pick(0x200));
    default:
        return (uint16_t)pick(700);
    }
}

TEST(system_calls)
{
    static const uint16_t values[] = {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0x00FF, 0x0100, 0x0101, 0x7FFF, 0x8000, 0x9FFE, 0x9FFF, 0xA000, 0xFFF8, 0xFFFF};
    static const char *const names[] = {"/", "/dev", "/dev/tty", "/dev/null", "/dev/led", "/dev/dip", "/f", "/d", "/d/g", "d", "..", "/tmp/.pipe0", "", "/dev/x"};
    static uint8_t        before[K_APP_END - K_APP_START];
    static uint8_t        data[600];
    static volatile long  number; /* setjmp をまたぐので、静的に置く */
    static volatile long  succeeded;

    random_state = 0x53797363u;
    succeeded = 0;
    for (number = 0; number < 60000; number++) {
        uint16_t block = pick(16) == 0 ? PICK(values) : BLOCK;
        uint8_t  call = pick(16) == 0 ? (uint8_t)random_bits() : (uint8_t)(LRX_SYS_EXIT + 1 + pick(LRX_SYS_UNAME - LRX_SYS_EXIT));
        size_t   index;
        int      result;

        if (call == LRX_SYS_EXIT) {
            continue; /* 戻らない。test_syscall が確かめる */
        }
        if (number % 200 == 0) { /* ときどき、初めからやり直す。FD 0 は空けておく（tty の入力を待たない） */
            bios_test_reset();
            bios_test_set_storage(0, 1);
            tty_init();
            k_fd_init();
            (void)k_close(0);
            bios_test_fs_put("/f", data, sizeof data);
            bios_test_fs_mkdir("/d");
            k_fd_save();
        }
        bios_test_clear_output();
        if (pick(20) == 0) {
            int command = (int)pick(BIOS_TEST_FS_COMMANDS);
            bios_test_fs_inject(command, (int)pick(2), -EIO);
        }
        bios_test_fs_set_chunk(pick(4) == 0 ? 1 + pick(300) : 0);
        /* 名前を、いくつかの番地に置いてから、引数を選ぶ */
        for (index = 0; index < 4; index++) {
            const char *name = PICK(names);
            memcpy(K_APP_PTR(0x0300u + 0x20u * index), name, strlen(name) + 1);
        }
        if (block >= K_APP_START && block <= K_APP_END - LRX_SYSARGS_SIZE) {
            uint8_t *at = K_APP_PTR(block);
            at[0] = call;
            for (index = 0; index < 3; index++) {
                uint16_t value = pick(6) == 0 ? PICK(values) : usual_argument(call, index);
                at[1 + 2 * index] = (uint8_t)value;
                at[2 + 2 * index] = (uint8_t)(value >> 8);
            }
        }
        memcpy(before, app_area, sizeof before);
        result = one_call(block);
        CHECK_CASE(number, result <= LRX_IO_MAX && result > -100);
        if (result < 0) {
            CHECK_CASE(number, memcmp(before, app_area, sizeof before) == 0);
        } else {
            succeeded++;
        }
        if (number % 200 == 199) { /* プログラムの後始末。CLOSE の失敗を仕込んだ分だけ、ハンドルが残りうる */
            command_cleanup();
            CHECK_CASE(number, k_open("/dev/null", O_READ) >= 0);
        }
    }
    CHECK(succeeded > 10000 && succeeded < 50000);
}

/* ---- シェルの行の実行（shell/shell.c。HostFS の誤りも起こす）---- */

/* 引数の数だけ書いて、開いたファイルを閉じずに終わるアプリ（後始末が閉じる） */
static uint16_t app_leaves_files_open(uint16_t argc, uint16_t argv)
{
    (void)argv;
    (void)k_open("/home/readme.txt", O_READ);
    (void)k_write(1, (const uint8_t *)"app\napp\napp\napp\napp\n", (uint16_t)(argc + 3));
    (void)k_close((uint16_t)pick(4));
    return (uint16_t)random_bits();
}

static void type_random_line(void)
{
    static const char *const words[] = {
        "echo", "pwd", "help", "cd", "x", "x", "nosuch", "/home", "/home/readme.txt", "..", "a", "/home/b", "/dev/null", "/dev/led",
        "/dev", "\"two words\"", "'", "|", "|", "|", ">", ">", ">>", "<", "/tmp", "255",
    };
    char   line[K_LINE_MAX + 1] = "";
    size_t count = 1 + pick(9);

    while (count-- != 0) {
        const char *word = PICK(words);
        if (strlen(line) + strlen(word) + 2 < sizeof line) {
            strcat(line, word);
            strcat(line, pick(8) == 0 ? "" : " ");
        }
    }
    strcat(line, "\r");
    bios_test_type(line);
}

static int boot_and_wait(void)
{
    switch (setjmp(bios_test_return)) {
    case 0:
        kmain();
        return 0;
    case BIOS_TEST_WAITING:
        return 1;
    default:
        return 0;
    }
}

TEST(shell_lines)
{
    static uint8_t       program[LRX_HEADER_SIZE + 1];
    static volatile long number;

    memcpy(program, "LRX\x1A\x01\x01\x01", 7);
    put_field(program, LRX_OFF_LOAD, 0x0100);
    put_field(program, LRX_OFF_ENTRY, 0x0100);
    put_field(program, LRX_OFF_IMAGE_SIZE, 1);
    put_field(program, LRX_OFF_STACK_SIZE, 64);
    random_state = 0x5368656Cu;
    for (number = 0; number < 4000; number++) {
        int         command = -1;
        const char *name = NULL;
        char        pipe_name[] = "/tmp/.pipe0";

        bios_test_reset();
        bios_test_set_storage(0, 1);
        bios_test_set_app(app_leaves_files_open);
        bios_test_fs_mkdir("/bin");
        bios_test_fs_mkdir("/home");
        bios_test_fs_mkdir("/tmp");
        bios_test_fs_put("/bin/x", program, sizeof program);
        bios_test_fs_put("/home/readme.txt", "hi\n", 3);
        if (pick(2) == 0) {
            command = (int)pick(BIOS_TEST_FS_COMMANDS);
            bios_test_fs_inject(command, (int)pick(12), -EIO);
        }
        if (pick(4) == 0) {
            bios_test_fs_set_capacity(sizeof program + 3 + pick(8));
        }
        type_random_line();
        type_random_line();
        type_random_line();
        CHECK_CASE(number, boot_and_wait()); /* どの行の後も、次の行を待つ */
        CHECK_CASE(number, !bios_test_program_running());
        /* 後始末: ハンドルと一時ファイルは残らない（CLOSE と UNLINK の失敗を起こしたときを除く。SC-17、AD-23） */
        if (command != BIOS_TEST_FS_CLOSE && command != BIOS_TEST_FS_CLOSEDIR) {
            CHECK_CASE(number, bios_test_fs_open_handles() == 0);
            if (command != BIOS_TEST_FS_UNLINK) {
                for (pipe_name[10] = '0'; pipe_name[10] <= '9'; pipe_name[10]++) {
                    CHECK_CASE(number, bios_test_fs_type(pipe_name) == 0);
                }
            }
        }
        /* 名前を書いていないファイルは、変わらない */
        name = "/bin/x";
        {
            size_t               length;
            const unsigned char *data = bios_test_fs_get(name, &length);
            CHECK_CASE(number, data != NULL && length == sizeof program && memcmp(data, program, length) == 0);
        }
    }
    CHECK(number == 4000);
}

int main(void)
{
    RUN(lines);
    RUN(paths);
    RUN(programs);
    RUN(system_calls);
    RUN(shell_lines);
    return test_finish("test_random");
}
