/* SPDX-License-Identifier: MIT */
/*
 * 起動からシェルまでのテスト（kernel/main.c、shell/）。テスト用の BIOS で、kmain を動かす。
 * docs/architecture.md の 3.1・3.2・3.7、AD-18〜AD-20。
 * 要件 BOOT-01〜BOOT-04、SH-02〜SH-05、CMD-01、ERR-03、FS-01、BSP-05（共通の部分が、別の BIOS でも動く）。
 * 組み込みコマンドの出力の道（FD 1・FD 2。AD-26）は、FD を差し替えて、組み込みコマンドを直接呼んで確かめる。
 */
#include <lrexos/errno.h>
#include <lrexos/version.h>

#include "../../shell/shell.h"
#include "bios_test.h"
#include "test.h"

#define PROMPT "lrex:/$ "

/* 起動の表示（テスト用の BIOS の名前で）。Storage の行は、テストごとに違う。 */
#define BANNER_HEAD                                 \
    "LrexOS v" LREXOS_VERSION "\r\n"                \
    "Copyright (c) 2026 rex0220\r\n"                \
    "Licensed under the MIT License.\r\n"           \
    "\r\n"                                          \
    "Platform : TestBoard\r\n"                      \
    "CPU      : TestCPU\r\n"                        \
    "Memory   : 64 KiB\r\n"                         \
    "Storage  : "
#define BANNER_NO_STORAGE BANNER_HEAD "none (TestFS not found)\r\n\r\n"

#define HELP_TEXT                                           \
    "Built-in commands:\r\n"                                \
    "  help            show this help\r\n"                  \
    "  cd [dir]        change the current directory\r\n"    \
    "  pwd             print the current directory\r\n"    \
    "  echo [arg...]   print the arguments\r\n"             \
    "  reboot          restart the OS\r\n"
/* ファイルに書いた help（LF のまま） */
#define HELP_LF                                           \
    "Built-in commands:\n"                                \
    "  help            show this help\n"                  \
    "  cd [dir]        change the current directory\n"    \
    "  pwd             print the current directory\n"    \
    "  echo [arg...]   print the arguments\n"             \
    "  reboot          restart the OS\n"

/* 入力を用意した後に、OS を起動する。OS がテストへ戻った理由（BIOS_TEST_*）を返す。 */
static int boot(void)
{
    /* setjmp の値は、変数に入れずに、その場で分ける（C の決まり） */
    switch (setjmp(bios_test_return)) {
    case 0:
        kmain();
        return 0; /* kmain は戻らないはず */
    case BIOS_TEST_WAITING:
        return BIOS_TEST_WAITING;
    case BIOS_TEST_REBOOT:
        return BIOS_TEST_REBOOT;
    case BIOS_TEST_HALT:
        return BIOS_TEST_HALT;
    default:
        return -1;
    }
}

/* HostFS が無い状態で起動して、text を打つ。 */
static int session(const char *text)
{
    bios_test_reset();
    bios_test_type(text);
    return boot();
}

/* テスト用の FS に、/home・/home/user・/home/readme.txt を作る。 */
static void make_tree(void)
{
    bios_test_fs_mkdir("/home");
    bios_test_fs_mkdir("/home/user");
    bios_test_fs_put("/home/readme.txt", "hi\n", 3);
}

/* HostFS がある状態（テスト用の FS に make_tree の木）で起動して、text を打つ。 */
static int session_fs(const char *text)
{
    bios_test_reset();
    bios_test_set_storage(0, 1);
    make_tree();
    bios_test_type(text);
    return boot();
}

/* 起動の表示の後（最初のプロンプトから）の出力。 */
static const unsigned char *shell_output(size_t *length)
{
    static const char    mark[] = "\r\n\r\n" PROMPT;
    const unsigned char *output = bios_test_output();
    size_t               total = bios_test_output_length();
    size_t               at;
    for (at = 0; at + sizeof mark - 1 <= total; at++) {
        if (memcmp(output + at, mark, sizeof mark - 1) == 0) {
            *length = total - (at + 4);
            return output + at + 4;
        }
    }
    *length = 0;
    return output;
}

#define CHECK_SHELL(expected)                                   \
    do {                                                        \
        size_t               shell_length;                      \
        const unsigned char *shell_text = shell_output(&shell_length); \
        CHECK_BYTES(shell_text, shell_length, expected);        \
    } while (0)

/* 作った文字列（長さは strlen）と比べる。 */
#define CHECK_SHELL_TEXT(expected)                                                  \
    do {                                                                            \
        size_t               shell_length;                                          \
        const unsigned char *shell_text = shell_output(&shell_length);              \
        size_t               expected_length = strlen(expected);                    \
        CHECK(shell_length == expected_length && memcmp(shell_text, (expected), expected_length) == 0); \
        if (shell_length != expected_length || memcmp(shell_text, (expected), expected_length) != 0) { \
            printf("  output:   \"");                                              \
            test_print_bytes(shell_text, shell_length);                             \
            printf("\"\n  expected: \"");                                          \
            test_print_bytes((const unsigned char *)(expected), expected_length);   \
            printf("\"\n");                                                         \
        }                                                                           \
    } while (0)

#define CHECK_STR(actual, expected) CHECK(strcmp((actual), (expected)) == 0)

/* ---- 起動（要件 BOOT-01〜BOOT-03）---- */

TEST(boot_without_storage)
{
    CHECK_INT(session(""), BIOS_TEST_WAITING);
    CHECK_BYTES(bios_test_output(), bios_test_output_length(), BANNER_NO_STORAGE PROMPT);
    CHECK_INT(kernel_storage_status(), -EIO);
}

TEST(boot_with_storage)
{
    bios_test_reset();
    bios_test_set_storage(0, 1);
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_BYTES(bios_test_output(), bios_test_output_length(),
                BANNER_HEAD "TestFS (protocol 1)\r\n\r\n" PROMPT);
    CHECK_INT(kernel_storage_status(), 0);
}

TEST(boot_with_unsupported_protocol)
{
    bios_test_reset();
    bios_test_set_storage(-EIO, 65535);
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_BYTES(bios_test_output(), bios_test_output_length(),
                BANNER_HEAD "none (TestFS protocol 65535 not supported)\r\n\r\n" PROMPT);
    CHECK_INT(kernel_storage_status(), -EIO);
}

/* ---- 空の行（要件 SH-02）---- */

TEST(empty_and_blank_lines_do_nothing)
{
    CHECK_INT(session("\r  \t \r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "\r\n" PROMPT "  \t \r\n" PROMPT);
}

/* ---- help（要件 CMD-01、AD-19）---- */

TEST(help_lists_what_this_version_has)
{
    CHECK_INT(session("help\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "help\r\n" HELP_TEXT PROMPT);
}

TEST(help_ignores_its_arguments)
{
    CHECK_INT(session("help echo \"x y\"\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "help echo \"x y\"\r\n" HELP_TEXT PROMPT);
}

/* ---- echo（要件 CMD-01、SH-02）---- */

TEST(echo_joins_arguments_with_one_space)
{
    CHECK_INT(session("echo hello   world\tagain\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo hello   world\tagain\r\n"
                       "hello world again\r\n" PROMPT);
}

TEST(echo_without_arguments_prints_a_newline)
{
    CHECK_INT(session("echo\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo\r\n\r\n" PROMPT);
}

TEST(echo_keeps_quoted_blanks_and_empty_arguments)
{
    CHECK_INT(session("echo \"a  b\" '' 'c\td'\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo \"a  b\" '' 'c\td'\r\n"
                       "a  b  c\td\r\n" PROMPT);
}

TEST(echo_has_no_options)
{
    CHECK_INT(session("echo -n -e a\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo -n -e a\r\n"
                       "-n -e a\r\n" PROMPT);
}

TEST(echo_with_sixteen_arguments)
{
    CHECK_INT(session("echo 1 2 3 4 5 6 7 8 9 a b c d e f\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo 1 2 3 4 5 6 7 8 9 a b c d e f\r\n"
                       "1 2 3 4 5 6 7 8 9 a b c d e f\r\n" PROMPT);
}

TEST(echo_with_the_longest_line)
{
    /* 127 文字の行: 「echo 」と、x が 122 個 */
    char   text[K_LINE_MAX + 2];
    size_t length;
    memcpy(text, "echo ", 5);
    memset(text + 5, 'x', K_LINE_MAX - 5);
    text[K_LINE_MAX] = '\r';
    text[K_LINE_MAX + 1] = '\0';
    CHECK_INT(session(text), BIOS_TEST_WAITING);
    (void)shell_output(&length);
    /* プロンプト、エコー 127 文字と改行、出力 122 文字と改行、プロンプト */
    CHECK_INT(length, 8 + 127 + 2 + 122 + 2 + 8);
}

TEST(echo_passes_high_bytes)
{
    CHECK_INT(session("echo \xE3\x81\x82\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo \xE3\x81\x82\r\n"
                       "\xE3\x81\x82\r\n" PROMPT);
}

/* ---- 無いコマンド（要件 SH-04、SH-05。Phase 1 の仮の動き）---- */

TEST(unknown_command_without_storage_is_an_io_error)
{
    CHECK_INT(session("hello\r/bin/ls -l\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello\r\n"
                       "hello: I/O error\r\n"
                PROMPT "/bin/ls -l\r\n"
                       "/bin/ls: I/O error\r\n" PROMPT);
}

TEST(unknown_command_with_storage_is_not_implemented_yet)
{
    bios_test_reset();
    bios_test_set_storage(0, 1);
    bios_test_type("hello\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello\r\n"
                       "hello: Function not implemented\r\n" PROMPT);
}

TEST(command_names_are_case_sensitive_and_exact)
{
    CHECK_INT(session("ECHO a\rech a\rechoo a\rHelp\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "ECHO a\r\n"
                       "ECHO: I/O error\r\n"
                PROMPT "ech a\r\n"
                       "ech: I/O error\r\n"
                PROMPT "echoo a\r\n"
                       "echoo: I/O error\r\n"
                PROMPT "Help\r\n"
                       "Help: I/O error\r\n" PROMPT);
}

TEST(quoted_command_name)
{
    CHECK_INT(session("\"echo\" a\r'my cmd'\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "\"echo\" a\r\n"
                       "a\r\n"
                PROMPT "'my cmd'\r\n"
                       "my cmd: I/O error\r\n" PROMPT);
}

/* ---- リダイレクト（要件 SH-03。Phase 1 の仮の動き: 実行しない）---- */

TEST(redirection_is_not_implemented_yet)
{
    CHECK_INT(session("echo a > out\recho b>>out\rhelp < in\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo a > out\r\n"
                       "echo: Function not implemented\r\n"
                PROMPT "echo b>>out\r\n"
                       "echo: Function not implemented\r\n"
                PROMPT "help < in\r\n"
                       "help: Function not implemented\r\n" PROMPT);
}

TEST(redirection_is_checked_before_the_command)
{
    /* 無いコマンドでも、リダイレクトのエラーが先（要件 ERR-05）。reboot も実行しない */
    CHECK_INT(session("nosuch > out\rreboot > out\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "nosuch > out\r\n"
                       "nosuch: Function not implemented\r\n"
                PROMPT "reboot > out\r\n"
                       "reboot: Function not implemented\r\n" PROMPT);
}

/* ---- 行の誤り（要件 SH-02、SH-03、AD-18）---- */

TEST(line_errors_are_reported_and_nothing_runs)
{
    CHECK_INT(session("echo \"abc\r"
                      "echo a > b > c\r"
                      "echo a >\r"
                      "> out\r"
                      "echo 1 2 3 4 5 6 7 8 9 a b c d e f g\r"
                      "echo ok\r"),
              BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo \"abc\r\n"
                       "lrex: unterminated quote\r\n"
                PROMPT "echo a > b > c\r\n"
                       "lrex: too many redirections\r\n"
                PROMPT "echo a >\r\n"
                       "lrex: missing file name\r\n"
                PROMPT "> out\r\n"
                       "lrex: missing command\r\n"
                PROMPT "echo 1 2 3 4 5 6 7 8 9 a b c d e f g\r\n"
                       "lrex: too many arguments\r\n"
                PROMPT "echo ok\r\n"
                       "ok\r\n" PROMPT);
}

TEST(reboot_in_a_bad_line_does_not_run)
{
    CHECK_INT(session("reboot \"\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "reboot \"\r\n"
                       "lrex: unterminated quote\r\n" PROMPT);
}

/* ---- reboot（要件 BOOT-04、CMD-01、AD-20）---- */

TEST(reboot_calls_the_bios)
{
    CHECK_INT(session("reboot\r"), BIOS_TEST_REBOOT);
    CHECK_SHELL(PROMPT "reboot\r\n");
    CHECK_INT(bios_test_cancel_count(), 1);
}

TEST(reboot_ignores_its_arguments)
{
    CHECK_INT(session("reboot now -f\r"), BIOS_TEST_REBOOT);
    CHECK_SHELL(PROMPT "reboot now -f\r\n");
}

TEST(reboot_discards_unread_input)
{
    /* Enter が CR LF: reboot の行は CR で決まり、LF と、続けて打った行が受信に残っている */
    bios_test_reset();
    bios_test_input("reboot\r\necho typed-ahead\r\n", 26);
    CHECK_INT(boot(), BIOS_TEST_REBOOT);
    CHECK_INT(bios_test_unread(), 0);
    CHECK_INT(bios_test_cancel_count(), 1);
    /* 起動し直す（テストでは、もう一度 kmain を呼ぶ）: 空の行も、打ってあった行も出ない */
    bios_test_clear_output();
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_BYTES(bios_test_output(), bios_test_output_length(), BANNER_NO_STORAGE PROMPT);
}

/* ---- Ctrl-C（要件 CON-05）---- */

TEST(break_discards_the_line_and_the_shell_goes_on)
{
    bios_test_reset();
    bios_test_type("echo lost");
    bios_test_break(1);
    bios_test_type("echo ok\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo lost^C\r\n"
                PROMPT "echo ok\r\n"
                       "ok\r\n" PROMPT);
}


/* ---- cd・pwd・プロンプト（要件 CMD-01、BOOT-03、FS-01。docs/architecture.md の 3.2）---- */

#define PROMPT_HOME "lrex:/home$ "
#define PROMPT_USER "lrex:/home/user$ "
#define PROMPT_DEV  "lrex:/dev$ "

TEST(pwd_after_boot_is_the_root)
{
    CHECK_INT(session("pwd\rpwd extra args\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "pwd\r\n"
                       "/\r\n"
                PROMPT "pwd extra args\r\n"
                       "/\r\n" PROMPT);
}

TEST(cd_moves_and_the_prompt_follows)
{
    CHECK_INT(session_fs("cd /home\rpwd\rcd user\rpwd\rcd ..\rcd ../..\rpwd\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT      "cd /home\r\n"
                PROMPT_HOME "pwd\r\n"
                            "/home\r\n"
                PROMPT_HOME "cd user\r\n"
                PROMPT_USER "pwd\r\n"
                            "/home/user\r\n"
                PROMPT_USER "cd ..\r\n"
                PROMPT_HOME "cd ../..\r\n"
                PROMPT      "pwd\r\n"
                            "/\r\n" PROMPT);
}

TEST(cd_without_an_argument_goes_to_the_root)
{
    CHECK_INT(session_fs("cd /home/user\rcd\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT      "cd /home/user\r\n"
                PROMPT_USER "cd\r\n" PROMPT);
}

TEST(cd_ignores_extra_arguments)
{
    CHECK_INT(session_fs("cd /home nosuch /dev\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "cd /home nosuch /dev\r\n" PROMPT_HOME);
}

TEST(cd_keeps_the_normalized_path)
{
    CHECK_INT(session_fs("cd //home/./user//\rpwd\rcd ../../..\rpwd\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT      "cd //home/./user//\r\n"
                PROMPT_USER "pwd\r\n"
                            "/home/user\r\n"
                PROMPT_USER "cd ../../..\r\n"
                PROMPT      "pwd\r\n"
                            "/\r\n" PROMPT);
}

TEST(cd_errors_keep_the_current_directory)
{
    char text[256];
    char expected[1024];
    char name64[65];
    memset(name64, 'x', 64);
    name64[64] = '\0';
    snprintf(text, sizeof text,
             "cd /home\rcd nosuch\rcd readme.txt\rcd \"\"\rcd /dev/tty\rcd /dev/nosuch\rcd /dev/tty/x\r"
             "cd \"a\tb\"\rcd %s\rpwd\r",
             name64);
    snprintf(expected, sizeof expected,
             PROMPT      "cd /home\r\n"
             PROMPT_HOME "cd nosuch\r\n"
                         "cd: No such file or directory\r\n"
             PROMPT_HOME "cd readme.txt\r\n"
                         "cd: Not a directory\r\n"
             PROMPT_HOME "cd \"\"\r\n"
                         "cd: No such file or directory\r\n"
             PROMPT_HOME "cd /dev/tty\r\n"
                         "cd: Not a directory\r\n"
             PROMPT_HOME "cd /dev/nosuch\r\n"
                         "cd: No such file or directory\r\n"
             PROMPT_HOME "cd /dev/tty/x\r\n"
                         "cd: Not a directory\r\n"
             PROMPT_HOME "cd \"a\tb\"\r\n"
                         "cd: Invalid argument\r\n"
             PROMPT_HOME "cd %s\r\n"
                         "cd: File name too long\r\n"
             PROMPT_HOME "pwd\r\n"
                         "/home\r\n" PROMPT_HOME,
             name64);
    CHECK_INT(session_fs(text), BIOS_TEST_WAITING);
    CHECK_SHELL_TEXT(expected);
}

TEST(cd_without_storage)
{
    /* / と /dev はカーネルが答える。ほかは EIO（要件 BOOT-02） */
    CHECK_INT(session("cd /dev\rpwd\rcd ..\rcd /home\rcd dev\rcd /\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT     "cd /dev\r\n"
                PROMPT_DEV "pwd\r\n"
                           "/dev\r\n"
                PROMPT_DEV "cd ..\r\n"
                PROMPT     "cd /home\r\n"
                           "cd: I/O error\r\n"
                PROMPT     "cd dev\r\n"
                PROMPT_DEV "cd /\r\n" PROMPT);
}

TEST(cd_to_the_longest_path)
{
    /* /<a が 63>/<b が 62> は 127 バイト（要件 FS-02）。そこからは、1 文字の名前も足せない */
    char a63[64];
    char b62[63];
    char dir[130];
    char text[256];
    char expected[1024];
    memset(a63, 'a', 63);
    a63[63] = '\0';
    memset(b62, 'b', 62);
    b62[62] = '\0';
    snprintf(dir, sizeof dir, "/%s/%s", a63, b62);
    CHECK_INT(strlen(dir), 127);

    bios_test_reset();
    bios_test_set_storage(0, 1);
    snprintf(text, sizeof text, "/%s", a63);
    bios_test_fs_mkdir(text);
    bios_test_fs_mkdir(dir);
    snprintf(text, sizeof text, "cd %s\rcd %s\rpwd\rcd x\rcd ..\r", a63, b62);
    bios_test_type(text);
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    snprintf(expected, sizeof expected,
             PROMPT       "cd %s\r\n"
             "lrex:/%s$ " "cd %s\r\n"
             "lrex:%s$ "  "pwd\r\n"
                          "%s\r\n"
             "lrex:%s$ "  "cd x\r\n"
                          "cd: File name too long\r\n"
             "lrex:%s$ "  "cd ..\r\n"
             "lrex:/%s$ ",
             a63, a63, b62, dir, dir, dir, dir, a63);
    CHECK_SHELL_TEXT(expected);
}

TEST(reboot_goes_back_to_the_root)
{
    /* 要件 BOOT-04: カレントディレクトリを初期化する */
    bios_test_reset();
    bios_test_set_storage(0, 1);
    make_tree();
    bios_test_type("cd /home/user\rreboot\r");
    CHECK_INT(boot(), BIOS_TEST_REBOOT);
    CHECK_SHELL(PROMPT "cd /home/user\r\n" PROMPT_USER "reboot\r\n");
    bios_test_clear_output();
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_BYTES(bios_test_output(), bios_test_output_length(),
                BANNER_HEAD "TestFS (protocol 1)\r\n\r\n" PROMPT);
}

TEST(break_keeps_the_current_directory)
{
    bios_test_reset();
    bios_test_set_storage(0, 1);
    make_tree();
    bios_test_type("cd /home\recho lost");
    bios_test_break(1);
    bios_test_type("pwd\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT      "cd /home\r\n"
                PROMPT_HOME "echo lost^C\r\n"
                PROMPT_HOME "pwd\r\n"
                            "/home\r\n" PROMPT_HOME);
}

/* ---- 出力の道（AD-26）: FD 1・FD 2 を差し替えて、組み込みコマンドを直接呼ぶ ---- */

/* HostFS がある状態で、起動と同じに tty と FD を初期化する（シェルは動かさない）。 */
static void prepare(void)
{
    bios_test_reset();
    bios_test_set_storage(0, 1);
    make_tree();
    tty_init();
    k_fd_init();
}

/* 1 行を解析して、組み込みコマンドとして実行する。 */
static int16_t builtin(const char *text)
{
    static char            buffer[K_LINE_MAX + 1];
    static shell_command_t parsed;
    snprintf(buffer, sizeof buffer, "%s", text);
    if (parse_line(buffer, &parsed) != PARSE_OK || parsed.argc == 0) {
        return 999;
    }
    return builtin_run(&parsed);
}

/* FD を閉じて、path を書くために開き直す（空いている最小の番号に入るので、同じ番号になる）。 */
static void file_to_fd(uint16_t fd, const char *path)
{
    CHECK_INT(k_close(fd), 0);
    CHECK_INT(k_open(path, O_WRITE | O_CREATE | O_TRUNC), fd);
}

#define CHECK_FILE(path, expected)                                    \
    do {                                                              \
        size_t               file_length;                             \
        const unsigned char *file_data = bios_test_fs_get(path, &file_length); \
        CHECK(file_data != NULL);                                     \
        if (file_data != NULL) {                                      \
            CHECK_BYTES(file_data, file_length, expected);            \
        }                                                             \
    } while (0)

TEST(builtins_write_to_fd_1)
{
    prepare();
    file_to_fd(1, "/out");
    CHECK_INT(builtin("echo a  \"b c\" ''"), 0);
    CHECK_INT(builtin("pwd"), 0);
    CHECK_INT(builtin("help"), 0);
    CHECK_INT(builtin("cd /home"), 0);
    CHECK_INT(builtin("pwd"), 0);
    CHECK_INT(k_close(1), 0);
    CHECK_FILE("/out", "a b c \n/\n" HELP_LF "/home\n");
    CHECK_INT(bios_test_output_length(), 0); /* コンソールには何も出ない */
}

TEST(builtin_run_tells_other_names)
{
    prepare();
    CHECK_INT(builtin("ls"), BUILTIN_NONE);
    CHECK_INT(builtin("/bin/echo a"), BUILTIN_NONE);
    CHECK_INT(builtin("CD /home"), BUILTIN_NONE);
    CHECK_STR(path_cwd, "/");
    CHECK_INT(bios_test_output_length(), 0);
}

TEST(builtins_write_the_rest_after_short_writes)
{
    prepare();
    file_to_fd(1, "/out");
    bios_test_fs_set_chunk(1);
    CHECK_INT(builtin("echo abc de"), 0);
    CHECK_INT(k_close(1), 0);
    CHECK_FILE("/out", "abc de\n");
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_WRITE), 7); /* 1 バイトずつ */
}

TEST(echo_stops_at_the_first_write_error)
{
    /* 空きが 3 バイト（/home/readme.txt の 3 バイトの外に）: "ab" と " " は書け、"cd" で ENOSPC。改行は書かない */
    prepare();
    file_to_fd(1, "/out");
    bios_test_fs_set_capacity(3 + 3);
    CHECK_INT(builtin("echo ab cd ef"), -ENOSPC);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_WRITE), 3);
    CHECK_INT(k_close(1), 0);
    CHECK_FILE("/out", "ab ");
}

TEST(a_short_write_then_an_error)
{
    /* 空きが 3 バイト: "abcd" は 3 バイトだけ書け、残りの "d" で ENOSPC */
    prepare();
    file_to_fd(1, "/out");
    bios_test_fs_set_capacity(3 + 3);
    CHECK_INT(builtin("echo abcd"), -ENOSPC);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_WRITE), 2);
    CHECK_INT(k_close(1), 0);
    CHECK_FILE("/out", "abc");
}

TEST(help_and_pwd_report_write_errors)
{
    prepare();
    file_to_fd(1, "/out");
    bios_test_fs_inject(BIOS_TEST_FS_WRITE, 0, -EIO);
    CHECK_INT(builtin("help"), -EIO);
    bios_test_fs_inject(BIOS_TEST_FS_WRITE, 0, -EIO);
    CHECK_INT(builtin("pwd"), -EIO);
    bios_test_fs_inject(BIOS_TEST_FS_WRITE, 1, -EIO); /* 改行で失敗 */
    CHECK_INT(builtin("pwd"), -EIO);
    CHECK_INT(k_close(1), 0);
    CHECK_FILE("/out", "/");
}

TEST(builtins_with_fd_1_closed_or_not_writable)
{
    prepare();
    CHECK_INT(k_close(1), 0);
    CHECK_INT(builtin("echo a"), -EBADF);
    CHECK_INT(builtin("echo"), -EBADF);
    CHECK_INT(builtin("help"), -EBADF);
    CHECK_INT(builtin("pwd"), -EBADF);
    CHECK_INT(builtin("cd /home"), 0); /* 書かない */
    CHECK_INT(k_open("/home/readme.txt", O_READ), 1);
    CHECK_INT(builtin("echo a"), -EBADF);
    CHECK_INT(bios_test_output_length(), 0);
}

TEST(builtins_with_devices_on_fd_1)
{
    prepare();
    CHECK_INT(k_close(1), 0);
    CHECK_INT(k_open("/dev/null", O_WRITE), 1);
    CHECK_INT(builtin("echo a"), 0);
    CHECK_INT(builtin("help"), 0);
    CHECK_INT(k_close(1), 0);
    CHECK_INT(k_open("/dev/led", O_WRITE), 1);
    CHECK_INT(builtin("echo 255"), -ENOSYS); /* Phase 4 まで（docs/architecture.md の 10 章） */
    CHECK_INT(bios_test_output_length(), 0);
}

TEST(shell_error_writes_to_fd_2)
{
    prepare();
    file_to_fd(2, "/err");
    shell_error("cd", "Not a directory");
    shell_error("lrex", "missing command");
    CHECK_INT(k_close(2), 0);
    CHECK_FILE("/err", "cd: Not a directory\nlrex: missing command\n");
    CHECK_INT(bios_test_output_length(), 0);
}

TEST(shell_error_ignores_write_errors)
{
    prepare();
    CHECK_INT(k_close(2), 0);
    shell_error("cd", "Not a directory"); /* 出す場所が無い。何も起きない */
    CHECK_INT(bios_test_output_length(), 0);
    CHECK_INT(bios_test_fs_total_calls(), 0);
    CHECK_INT(k_open("/err", O_WRITE | O_CREATE), 2);
    bios_test_fs_inject(BIOS_TEST_FS_WRITE, 0, -EIO); /* 名前で失敗しても、残りは書く */
    shell_error("cd", "Not a directory");
    CHECK_INT(k_close(2), 0);
    CHECK_FILE("/err", ": Not a directory\n");
}

TEST(cd_results)
{
    prepare();
    CHECK_INT(builtin("cd /home/user"), 0);
    CHECK_STR(path_cwd, "/home/user");
    CHECK_INT(builtin("cd ../readme.txt"), -ENOTDIR);
    CHECK_INT(builtin("cd /nosuch"), -ENOENT);
    CHECK_INT(builtin("cd ''"), -ENOENT);
    CHECK_INT(builtin("cd /dev/led"), -ENOTDIR);
    CHECK_STR(path_cwd, "/home/user");
    bios_test_fs_inject(BIOS_TEST_FS_STAT, 0, -EIO);
    CHECK_INT(builtin("cd .."), -EIO);
    CHECK_STR(path_cwd, "/home/user");
    CHECK_INT(builtin("cd"), 0);
    CHECK_STR(path_cwd, "/");
    /* / と /dev は HostFS に聞かない。cd は開かない */
    CHECK_INT(builtin("cd /dev"), 0);
    CHECK_STR(path_cwd, "/dev");
    /* STAT は /home/user・../readme.txt・/nosuch・..（仕掛け）の 4 回。'' は解決で、/dev/led は表で答える */
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_STAT), 4);
    CHECK_INT(bios_test_fs_total_calls(), 4);
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

int main(void)
{
    RUN(boot_without_storage);
    RUN(boot_with_storage);
    RUN(boot_with_unsupported_protocol);
    RUN(empty_and_blank_lines_do_nothing);
    RUN(help_lists_what_this_version_has);
    RUN(help_ignores_its_arguments);
    RUN(echo_joins_arguments_with_one_space);
    RUN(echo_without_arguments_prints_a_newline);
    RUN(echo_keeps_quoted_blanks_and_empty_arguments);
    RUN(echo_has_no_options);
    RUN(echo_with_sixteen_arguments);
    RUN(echo_with_the_longest_line);
    RUN(echo_passes_high_bytes);
    RUN(unknown_command_without_storage_is_an_io_error);
    RUN(unknown_command_with_storage_is_not_implemented_yet);
    RUN(command_names_are_case_sensitive_and_exact);
    RUN(quoted_command_name);
    RUN(redirection_is_not_implemented_yet);
    RUN(redirection_is_checked_before_the_command);
    RUN(line_errors_are_reported_and_nothing_runs);
    RUN(reboot_in_a_bad_line_does_not_run);
    RUN(reboot_calls_the_bios);
    RUN(reboot_ignores_its_arguments);
    RUN(reboot_discards_unread_input);
    RUN(break_discards_the_line_and_the_shell_goes_on);
    RUN(pwd_after_boot_is_the_root);
    RUN(cd_moves_and_the_prompt_follows);
    RUN(cd_without_an_argument_goes_to_the_root);
    RUN(cd_ignores_extra_arguments);
    RUN(cd_keeps_the_normalized_path);
    RUN(cd_errors_keep_the_current_directory);
    RUN(cd_without_storage);
    RUN(cd_to_the_longest_path);
    RUN(reboot_goes_back_to_the_root);
    RUN(break_keeps_the_current_directory);
    RUN(builtins_write_to_fd_1);
    RUN(builtin_run_tells_other_names);
    RUN(builtins_write_the_rest_after_short_writes);
    RUN(echo_stops_at_the_first_write_error);
    RUN(a_short_write_then_an_error);
    RUN(help_and_pwd_report_write_errors);
    RUN(builtins_with_fd_1_closed_or_not_writable);
    RUN(builtins_with_devices_on_fd_1);
    RUN(shell_error_writes_to_fd_2);
    RUN(shell_error_ignores_write_errors);
    RUN(cd_results);
    return test_finish("test_shell");
}
