/* SPDX-License-Identifier: MIT */
/*
 * 起動からシェルまでのテスト（kernel/main.c、shell/）。テスト用の BIOS で、kmain を動かす。
 * docs/architecture.md の 3.1・3.2・3.7、AD-18〜AD-20。
 * 要件 BOOT-01〜BOOT-04、SH-02〜SH-05、CMD-01、ERR-03、FS-01、BSP-05（共通の部分が、別の BIOS でも動く）。
 * 組み込みコマンドの出力の道（FD 1・FD 2。AD-26）は、FD を差し替えて、組み込みコマンドを直接呼んで確かめる。
 * 外部コマンド（AD-28。要件 SH-04、SH-06、EXE-04）は、小さな LRX を置き、アプリの代わりの関数で確かめる。
 * リダイレクト（AD-31。要件 SH-03、SH-05、FS-09、ERR-05）は、組み込みコマンドと、アプリの代わりで確かめる。
 * パイプ（AD-23、AD-24。要件 SH-07、ERR-05、syscall.md の SC-29）は、名前でふるまいを変えるアプリの代わりで確かめる。
 * 本物の HostFS では起こせない誤り（一時ファイルの CLOSE・OPEN・STAT の失敗）も、ここで起こす（6.1）。
 * LRX の検査そのものは test_program.c が確かめる。
 */
#include <lrexos/bios.h>
#include <lrexos/errno.h>
#include <lrexos/lrx.h>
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
    "  reboot          restart the OS\r\n"                  \
    "External commands (in /bin):\r\n"                     \
    "  ls [-1] [path]   cat [file...]   cp src dst   rm file...\r\n" \
    "  mkdir dir...   uname   hello [arg...]\r\n"                \
    "  grep text [file...]   wc [file...]   head [-n lines] [file]\r\n" \
    "  hexdump [file...]\r\n"                                \
    "Redirection and pipes:\r\n"                           \
    "  command < file   command > file   command >> file\r\n" \
    "  command | command\r\n"
/* ファイルに書いた help（LF のまま） */
#define HELP_LF                                           \
    "Built-in commands:\n"                                \
    "  help            show this help\n"                  \
    "  cd [dir]        change the current directory\n"    \
    "  pwd             print the current directory\n"    \
    "  echo [arg...]   print the arguments\n"             \
    "  reboot          restart the OS\n"                  \
    "External commands (in /bin):\n"                     \
    "  ls [-1] [path]   cat [file...]   cp src dst   rm file...\n" \
    "  mkdir dir...   uname   hello [arg...]\n"                \
    "  grep text [file...]   wc [file...]   head [-n lines] [file]\n" \
    "  hexdump [file...]\n"                                \
    "Redirection and pipes:\n"                             \
    "  command < file   command > file   command >> file\n" \
    "  command | command\n"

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

/* テスト用の FS のファイルの中身 */
#define CHECK_FILE(path, expected)                                    \
    do {                                                              \
        size_t               file_length;                             \
        const unsigned char *file_data = bios_test_fs_get(path, &file_length); \
        CHECK(file_data != NULL);                                     \
        if (file_data != NULL) {                                      \
            CHECK_BYTES(file_data, file_length, expected);            \
        }                                                             \
    } while (0)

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

/* ---- 無いコマンド（要件 SH-04、SH-05。AD-28）---- */

TEST(unknown_command_without_storage_is_an_io_error)
{
    CHECK_INT(session("hello\r/bin/ls -l\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello\r\n"
                       "hello: I/O error\r\n"
                PROMPT "/bin/ls -l\r\n"
                       "/bin/ls: I/O error\r\n" PROMPT);
}

TEST(unknown_command_with_storage_is_not_found)
{
    /* /bin が無くても、ある（空）でも同じ。/ を含む名前も同じ */
    bios_test_reset();
    bios_test_set_storage(0, 1);
    bios_test_type("hello\r/bin/ls\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello\r\n"
                       "hello: No such file or directory\r\n"
                PROMPT "/bin/ls\r\n"
                       "/bin/ls: No such file or directory\r\n" PROMPT);

    bios_test_reset();
    bios_test_set_storage(0, 1);
    bios_test_fs_mkdir("/bin");
    bios_test_type("hello\rnosuch/x\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello\r\n"
                       "hello: No such file or directory\r\n"
                PROMPT "nosuch/x\r\n"
                       "nosuch/x: No such file or directory\r\n" PROMPT);
    CHECK_INT(bios_test_program()->calls, 0);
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

/* ---- 外部コマンド（要件 SH-04、SH-06、EXE-04。AD-28、AD-06）---- */

/* アプリの代わりがすること */
enum {
    APP_PRINT_ARGS, /* 引数を 1 行に 1 つ、FD 1 に書いて、app_status を返す */
    APP_EXIT_EINTR, /* Ctrl-C で終わったときと同じに、program_exit(-EINTR) */
    APP_CHANGE_FDS, /* FD 1 を閉じて /out を開き、/home/readme.txt を開いたまま返す */
    APP_COPY_INPUT, /* FD 0 を終わりまで読んで、FD 1 に書く（FD 0 を tty にしたままでは使わない） */
    APP_BY_NAME     /* argv[0] でふるまいを変える（パイプのテスト。named_app） */
};
static int      app_mode;
static uint16_t app_status;

static uint16_t named_app(uint16_t argc, uint16_t argv);

static uint16_t peek16(uint16_t address)
{
    const uint8_t *at = K_APP_PTR(address);
    return (uint16_t)(at[0] | (at[1] << 8));
}

static uint16_t shell_app(uint16_t argc, uint16_t argv)
{
    uint16_t index;
    switch (app_mode) {
    case APP_EXIT_EINTR:
        program_exit(-EINTR);
        return 0; /* 来ない */
    case APP_CHANGE_FDS:
        (void)k_close(1);
        (void)k_open("/out", O_WRITE | O_CREATE | O_TRUNC);
        (void)k_open("/home/readme.txt", O_READ);
        (void)shell_write(1, "to file\n");
        return 0;
    case APP_COPY_INPUT: {
        uint8_t buf[8];
        int16_t length;
        while ((length = k_read(0, buf, sizeof buf)) > 0) {
            (void)k_write(1, buf, (uint16_t)length);
        }
        return 0;
    }
    case APP_BY_NAME:
        return named_app(argc, argv);
    default:
        for (index = 0; index < argc; index++) {
            const char *arg = (const char *)K_APP_PTR(peek16((uint16_t)(argv + index * 2u)));
            (void)shell_write(1, arg);
            (void)shell_write(1, "\n");
        }
        return app_status;
    }
}

/* 正しい LRX（イメージ 1 バイト、BSS 0、スタック 64、入口 0x0100）を path に置く */
static void put_program(const char *path)
{
    unsigned char lrx[LRX_HEADER_SIZE + 1];
    memset(lrx, 0, sizeof lrx);
    lrx[0] = LRX_MAGIC_0;
    lrx[1] = LRX_MAGIC_1;
    lrx[2] = LRX_MAGIC_2;
    lrx[3] = LRX_MAGIC_3;
    lrx[LRX_OFF_FORMAT] = LRX_FORMAT;
    lrx[LRX_OFF_ARCH] = LRX_ARCH_Z80;
    lrx[LRX_OFF_ABI] = LRX_ABI;
    lrx[LRX_OFF_LOAD] = (unsigned char)LRX_LOAD;
    lrx[LRX_OFF_LOAD + 1] = (unsigned char)(LRX_LOAD >> 8);
    lrx[LRX_OFF_ENTRY] = (unsigned char)LRX_LOAD;
    lrx[LRX_OFF_ENTRY + 1] = (unsigned char)(LRX_LOAD >> 8);
    lrx[LRX_OFF_IMAGE_SIZE] = 1;
    lrx[LRX_OFF_STACK_SIZE] = LRX_STACK_MIN;
    lrx[LRX_HEADER_SIZE] = 0xC9; /* RET */
    bios_test_fs_put(path, lrx, sizeof lrx);
}

/* HostFS がある状態（make_tree の木と、/bin/hello）を用意する（起動はしない）。 */
static void prepare_bin(int mode)
{
    bios_test_reset();
    bios_test_set_storage(0, 1);
    make_tree();
    bios_test_fs_mkdir("/bin");
    put_program("/bin/hello");
    bios_test_set_app(shell_app);
    app_mode = mode;
    app_status = 0;
}

/* prepare_bin の状態で起動して、text を打つ。 */
static int session_bin(int mode, const char *text)
{
    prepare_bin(mode);
    bios_test_type(text);
    return boot();
}

TEST(external_command_from_bin)
{
    CHECK_INT(session_bin(APP_PRINT_ARGS, "hello a  'b c' ''\r"), BIOS_TEST_WAITING);
    /* argv は打たれたまま（argv[0] は打った名前） */
    CHECK_SHELL(PROMPT "hello a  'b c' ''\r\n"
                       "hello\r\n"
                       "a\r\n"
                       "b c\r\n"
                       "\r\n" PROMPT);
    CHECK_INT(bios_test_program()->calls, 1);
    CHECK_INT(bios_test_program()->argc, 4);
    CHECK_INT(bios_test_program()->entry, LRX_LOAD);
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

TEST(builtins_come_before_bin)
{
    /* /bin/echo があっても、組み込みの echo が動く（要件 SH-04 の 1） */
    bios_test_reset();
    bios_test_set_storage(0, 1);
    bios_test_fs_mkdir("/bin");
    put_program("/bin/echo");
    bios_test_set_app(shell_app);
    app_mode = APP_PRINT_ARGS;
    bios_test_type("echo a\r/bin/echo a\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo a\r\n"
                       "a\r\n"
                PROMPT "/bin/echo a\r\n"
                       "/bin/echo\r\n"
                       "a\r\n" PROMPT);
    CHECK_INT(bios_test_program()->calls, 1);
}

TEST(names_with_a_slash_are_paths)
{
    /* 相対パスはカレントディレクトリから。/bin/ は足さない */
    CHECK_INT(session_bin(APP_PRINT_ARGS,
                          "/bin/hello\rbin/hello\r/home/../bin//hello x\rcd /bin\r./hello\rhello\r"
                          "bin/hello\r"),
              BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "/bin/hello\r\n"
                       "/bin/hello\r\n"
                PROMPT "bin/hello\r\n"
                       "bin/hello\r\n"
                PROMPT "/home/../bin//hello x\r\n"
                       "/home/../bin//hello\r\n"
                       "x\r\n"
                PROMPT "cd /bin\r\n"
                "lrex:/bin$ ./hello\r\n"
                       "./hello\r\n"
                "lrex:/bin$ hello\r\n"
                       "hello\r\n"
                "lrex:/bin$ bin/hello\r\n"
                       "bin/hello: No such file or directory\r\n"
                "lrex:/bin$ ");
    CHECK_INT(bios_test_program()->calls, 5);
}

TEST(external_command_errors)
{
    char line[K_LINE_MAX + 2];
    char expected[1024];

    /* 名前の要素が 64 バイト（/bin/ を足しても、足さなくても長すぎる） */
    memset(line, 'a', 64);
    line[64] = '\0';
    snprintf(expected, sizeof expected,
             PROMPT "/bin\r\n"
                    "/bin: Is a directory\r\n"
             PROMPT "bin\r\n"
                    "bin: No such file or directory\r\n"
             PROMPT "/dev/tty\r\n"
                    "/dev/tty: Exec format error\r\n"
             PROMPT "/home/readme.txt\r\n"
                    "/home/readme.txt: Exec format error\r\n"
             PROMPT "%s\r\n"
                    "%s: File name too long\r\n"
             PROMPT "hello\r\n"
                    "hello\r\n" PROMPT,
             line, line);
    {
        char text[512];
        snprintf(text, sizeof text, "/bin\rbin\r/dev/tty\r/home/readme.txt\r%s\rhello\r", line);
        CHECK_INT(session_bin(APP_PRINT_ARGS, text), BIOS_TEST_WAITING);
    }
    CHECK_SHELL_TEXT(expected);
    /* 断られたときは、アプリは動かず、ハンドルも残らない。次のコマンドは動く */
    CHECK_INT(bios_test_program()->calls, 1);
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

TEST(external_command_with_the_longest_name)
{
    /* 127 バイトの名前（/ が無い）: /bin/ を足すと 132 バイト。置き場所（133 バイト）からあふれない。
     * line は名前と NUL、text は名前と CR と NUL のちょうどの大きさ（GCC の -Wformat-truncation が、
     * 配列の大きさから、切れないことを確かめられる） */
    char line[K_LINE_MAX + 1];
    char text[K_LINE_MAX + 2];
    char expected[512];
    memset(line, 'b', K_LINE_MAX);
    line[K_LINE_MAX] = '\0';
    snprintf(text, sizeof text, "%s\r", line);
    CHECK_INT(session_bin(APP_PRINT_ARGS, text), BIOS_TEST_WAITING);
    snprintf(expected, sizeof expected, PROMPT "%s\r\n%s: File name too long\r\n" PROMPT, line, line);
    CHECK_SHELL_TEXT(expected);
}

TEST(external_command_without_storage)
{
    /* HostFS が無い: k_stat の EIO。/dev の名前は表で答えるので ENOEXEC */
    CHECK_INT(session("hello\r/dev/tty\r/dev\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello\r\n"
                       "hello: I/O error\r\n"
                PROMPT "/dev/tty\r\n"
                       "/dev/tty: Exec format error\r\n"
                PROMPT "/dev\r\n"
                       "/dev: Is a directory\r\n" PROMPT);
}

TEST(exit_codes_are_not_shown)
{
    /* 要件 SH-06: 0〜255 のどれも出さない */
    bios_test_reset();
    bios_test_set_storage(0, 1);
    bios_test_fs_mkdir("/bin");
    put_program("/bin/hello");
    bios_test_set_app(shell_app);
    app_mode = APP_PRINT_ARGS;
    app_status = 0x1FF; /* 下位 8 ビットの 255 */
    bios_test_type("hello\rhello\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello\r\n"
                       "hello\r\n"
                PROMPT "hello\r\n"
                       "hello\r\n" PROMPT);
}

TEST(interrupted_program_prints_nothing)
{
    /* -EINTR（SC-16）: 文を出さない。次のコマンドは動く */
    CHECK_INT(session_bin(APP_EXIT_EINTR, "hello\rpwd\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello\r\n"
                PROMPT "pwd\r\n"
                       "/\r\n" PROMPT);
    CHECK_INT(bios_test_program()->calls, 1);
    CHECK_INT(bios_test_program_running(), 0);
}

TEST(fds_are_restored_after_an_external_command)
{
    /* AD-06: アプリが FD 1 を差し替え、FD 3 を開いたままでも、次のコマンドの出力は tty に届き、何も残らない */
    CHECK_INT(session_bin(APP_CHANGE_FDS, "hello\recho ok\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello\r\n"
                PROMPT "echo ok\r\n"
                       "ok\r\n" PROMPT);
    CHECK_FILE("/out", "to file\n");
    CHECK_INT(bios_test_fs_open_handles(), 0);
    CHECK_INT(k_open("/dev/null", O_READ), 3);
}

/* ---- リダイレクト（要件 SH-03、SH-05、FS-09、ERR-05。AD-31）---- */

/* path が無ければ 1 */
#define CHECK_NO_FILE(path) CHECK(bios_test_fs_type(path) == 0)

TEST(redirect_the_output_of_builtins)
{
    /* > は作るか空にして書き、>> は作るか末尾に足す。記号はどこに書いてもよく、前後の空白は無くてもよい。
     * コンソールには何も出ず、次の行の出力は tty に戻る */
    CHECK_INT(session_fs("echo a > /out\r"
                         "echo b>>/out\r"
                         "pwd >> /out\r"
                         "help > /help\r"
                         "> /new echo x  y\r"
                         "echo z >>/new2\r"
                         "echo back\r"),
              BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo a > /out\r\n"
                PROMPT "echo b>>/out\r\n"
                PROMPT "pwd >> /out\r\n"
                PROMPT "help > /help\r\n"
                PROMPT "> /new echo x  y\r\n"
                PROMPT "echo z >>/new2\r\n"
                PROMPT "echo back\r\n"
                       "back\r\n" PROMPT);
    CHECK_FILE("/out", "a\nb\n/\n");
    CHECK_FILE("/help", HELP_LF);
    CHECK_FILE("/new", "x y\n");
    CHECK_FILE("/new2", "z\n");
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

TEST(redirect_truncates_and_takes_quoted_and_relative_names)
{
    /* > は前の中身を消す。名前は引用符で空白を含められる。相対パスはカレントディレクトリから */
    CHECK_INT(session_fs("echo long-line > /out\recho s > /out\rcd /home\recho q > 'my file'\recho r>>\"my file\"\r"),
              BIOS_TEST_WAITING);
    CHECK_FILE("/out", "s\n");
    CHECK_FILE("/home/my file", "q\nr\n");
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

TEST(redirect_the_input_of_builtins)
{
    /* 組み込みコマンドは標準入力を読まないが、開いて、後始末で閉じる */
    CHECK_INT(session_fs("echo a < /home/readme.txt\rpwd</home/readme.txt\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo a < /home/readme.txt\r\n"
                       "a\r\n"
                PROMPT "pwd</home/readme.txt\r\n"
                       "/\r\n" PROMPT);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_OPEN), 2);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_CLOSE), 2);
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

TEST(redirect_errors_run_nothing)
{
    /* 開けなければ <コマンド名>: <文> を出し、実行しない。入力を先に開き（書いた順によらない）、
     * 開けなければ出力を開かない（ERR-05） */
    CHECK_INT(session_fs("echo a < /nosuch\r"
                         "echo a > /nosuch/out\r"
                         "echo a > /home\r"
                         "echo a > ''\r"
                         "echo a < /nosuch > /new\r"
                         "echo a > /new < /home\r"
                         "echo a >> /new < /home/readme.txt/x\r"
                         "cd /home < /nosuch\r"
                         "reboot < /nosuch\r"
                         "pwd\r"),
              BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo a < /nosuch\r\n"
                       "echo: No such file or directory\r\n"
                PROMPT "echo a > /nosuch/out\r\n"
                       "echo: No such file or directory\r\n"
                PROMPT "echo a > /home\r\n"
                       "echo: Is a directory\r\n"
                PROMPT "echo a > ''\r\n"
                       "echo: No such file or directory\r\n"
                PROMPT "echo a < /nosuch > /new\r\n"
                       "echo: No such file or directory\r\n"
                PROMPT "echo a > /new < /home\r\n"
                       "echo: Is a directory\r\n"
                PROMPT "echo a >> /new < /home/readme.txt/x\r\n"
                       "echo: Not a directory\r\n"
                PROMPT "cd /home < /nosuch\r\n"
                       "cd: No such file or directory\r\n"
                PROMPT "reboot < /nosuch\r\n"
                       "reboot: No such file or directory\r\n"
                PROMPT "pwd\r\n"
                       "/\r\n" PROMPT);
    CHECK_NO_FILE("/new");
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

TEST(redirect_one_writer)
{
    /* 開いているファイルは、書くためには開けない（FS-09）: 入力を開いた後の出力が EBUSY で、中身は変わらない */
    CHECK_INT(session_fs("cat < /home/readme.txt > /home/readme.txt\r"
                         "cat < /home/readme.txt >> /home/readme.txt\r"
                         "echo a >> home/readme.txt < /home/../home/readme.txt\r"),
              BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "cat < /home/readme.txt > /home/readme.txt\r\n"
                       "cat: Resource busy\r\n"
                PROMPT "cat < /home/readme.txt >> /home/readme.txt\r\n"
                       "cat: Resource busy\r\n"
                PROMPT "echo a >> home/readme.txt < /home/../home/readme.txt\r\n"
                       "echo: Resource busy\r\n" PROMPT);
    CHECK_FILE("/home/readme.txt", "hi\n");
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

TEST(redirect_before_looking_for_the_command)
{
    /* 開くのはコマンドを探すより先: 無いコマンドでも、出力のファイルを作るか空にし、入力は開いて閉じる。
     * cd も、出力のファイルを作ってから移る */
    CHECK_INT(session_fs("echo old > /f\rnosuch > /f\rnosuch < /home/readme.txt\rnosuch < /home\rcd /home > /f2\r"),
              BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo old > /f\r\n"
                PROMPT "nosuch > /f\r\n"
                       "nosuch: No such file or directory\r\n"
                PROMPT "nosuch < /home/readme.txt\r\n"
                       "nosuch: No such file or directory\r\n"
                PROMPT "nosuch < /home\r\n"
                       "nosuch: Is a directory\r\n"
                PROMPT "cd /home > /f2\r\n" PROMPT_HOME);
    CHECK_FILE("/f", "");
    CHECK_FILE("/f2", "");
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

TEST(reboot_with_a_redirection)
{
    /* reboot > f は、f を作るか空にしてから、開いたまま起動し直す。起動の接続（RESET）がハンドルを閉じる */
    bios_test_reset();
    bios_test_set_storage(0, 1);
    make_tree();
    bios_test_type("echo old > /f\rreboot > /f\r");
    CHECK_INT(boot(), BIOS_TEST_REBOOT);
    CHECK_FILE("/f", "");
    CHECK_INT(bios_test_fs_open_handles(), 1);
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

TEST(redirect_without_storage_and_to_devices)
{
    /* HostFS が無い: ファイルは EIO。/dev はカーネルが答える。デバイスでは、作る・空にする・追記のフラグを
     * 無視する（SC-07）。向きが無ければ EINVAL。/dev の中に作れない（4.1 の表） */
    CHECK_INT(session("echo a > /out\r"
                      "echo b > /dev/tty\r"
                      "echo c >> /dev/tty < /dev/tty\r"
                      "echo d > /dev/null\r"
                      "echo e > /dev/dip\r"
                      "echo f < /dev/led\r"
                      "echo g > /dev\r"
                      "echo h > /dev/nosuch\r"
                      "echo i < /dev/nosuch\r"
                      "echo j < /out\r"),
              BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo a > /out\r\n"
                       "echo: I/O error\r\n"
                PROMPT "echo b > /dev/tty\r\n"
                       "b\r\n"
                PROMPT "echo c >> /dev/tty < /dev/tty\r\n"
                       "c\r\n"
                PROMPT "echo d > /dev/null\r\n"
                PROMPT "echo e > /dev/dip\r\n"
                       "echo: Invalid argument\r\n"
                PROMPT "echo f < /dev/led\r\n"
                       "echo: Invalid argument\r\n"
                PROMPT "echo g > /dev\r\n"
                       "echo: Is a directory\r\n"
                PROMPT "echo h > /dev/nosuch\r\n"
                       "echo: Invalid argument\r\n"
                PROMPT "echo i < /dev/nosuch\r\n"
                       "echo: No such file or directory\r\n"
                PROMPT "echo j < /out\r\n"
                       "echo: I/O error\r\n" PROMPT);
}

TEST(redirect_write_errors_of_builtins)
{
    /* 出力のファイルへの書き込みの誤りは、FD 2（tty のまま）に出す（AD-26）。空きが 3 バイト（readme の外に） */
    bios_test_reset();
    bios_test_set_storage(0, 1);
    make_tree();
    bios_test_fs_set_capacity(3 + 3);
    bios_test_type("echo ab cd > /out\recho ok\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo ab cd > /out\r\n"
                       "echo: No space left on device\r\n"
                PROMPT "echo ok\r\n"
                       "ok\r\n" PROMPT);
    CHECK_FILE("/out", "ab ");
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

TEST(redirect_close_errors_are_not_shown)
{
    /* 後始末の CLOSE のエラーは出さない（AD-06、SC-17）。FD は空いて、次の行は tty に出る。HostFS のハンドルは
     * 残り（要件 EXE-06 の例外）、書き手が残るので、同じファイルは開けない。reboot で回復する */
    bios_test_reset();
    bios_test_set_storage(0, 1);
    make_tree();
    bios_test_fs_inject(BIOS_TEST_FS_CLOSE, 0, -EIO);
    bios_test_type("echo a > /out\recho b\recho c > /out\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo a > /out\r\n"
                PROMPT "echo b\r\n"
                       "b\r\n"
                PROMPT "echo c > /out\r\n"
                       "echo: Resource busy\r\n" PROMPT);
    CHECK_FILE("/out", "a\n");
    CHECK_INT(bios_test_fs_open_handles(), 1);
}

TEST(redirect_external_commands)
{
    /* 外部コマンドにも効く: 入力は FD 0、出力は FD 1。名前は引数に数えない。終わったら tty に戻り、何も残らない */
    CHECK_INT(session_bin(APP_COPY_INPUT,
                          "hello < /home/readme.txt > /out\r"
                          "hello >> /out < /home/readme.txt\r"
                          "hello < /home/readme.txt\r"),
              BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello < /home/readme.txt > /out\r\n"
                PROMPT "hello >> /out < /home/readme.txt\r\n"
                PROMPT "hello < /home/readme.txt\r\n"
                       "hi\r\n" PROMPT);
    CHECK_FILE("/out", "hi\nhi\n");
    CHECK_INT(bios_test_program()->calls, 3);
    CHECK_INT(bios_test_program()->argc, 1);
    CHECK_INT(bios_test_fs_open_handles(), 0);
    CHECK_INT(session_bin(APP_PRINT_ARGS, "hello a > /out b\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello a > /out b\r\n" PROMPT);
    CHECK_FILE("/out", "hello\na\nb\n");
    CHECK_INT(bios_test_program()->argc, 3);
}

TEST(redirect_onto_the_program_itself)
{
    /* hello > /bin/hello: シェルが /bin/hello を空にした後、ローダーの open が EBUSY（syscall.md の 10 章） */
    CHECK_INT(session_bin(APP_PRINT_ARGS, "hello > /bin/hello\rhello\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello > /bin/hello\r\n"
                       "hello: Resource busy\r\n"
                PROMPT "hello\r\n"
                       "hello: Exec format error\r\n" PROMPT);
    CHECK_FILE("/bin/hello", "");
    CHECK_INT(bios_test_program()->calls, 0);
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

TEST(redirect_failure_after_the_input)
{
    /* 入力を開いた後に出力を開けない: 文を出して実行せず、開いた入力も閉じる（3.2。B.2 の 2-C05） */
    prepare_bin(APP_PRINT_ARGS);
    bios_test_fs_inject(BIOS_TEST_FS_OPEN, 1, -EIO); /* 2 回目の OPEN（出力） */
    bios_test_type("hello < /home/readme.txt > /out\rhello < /home/readme.txt > /nosuch/out\rhello\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello < /home/readme.txt > /out\r\n"
                       "hello: I/O error\r\n"
                PROMPT "hello < /home/readme.txt > /nosuch/out\r\n"
                       "hello: No such file or directory\r\n"
                PROMPT "hello\r\n"
                       "hello\r\n" PROMPT);
    CHECK_NO_FILE("/out");
    CHECK_INT(bios_test_program()->calls, 1);
    CHECK_INT(bios_test_fs_open_handles(), 0);
}

/* ---- パイプ（要件 SH-07、ERR-05。AD-23、AD-24、syscall.md の SC-29）---- */

/*
 * 段の記録: 名前でふるまいを変えるアプリ（named_app）は、始まったときに「名前:今ある一時ファイルの番号/HostFS の
 * ハンドルの数 」を足す（ローダーは、アプリを始める前に LRX を閉じる）。
 */
static char    app_log[512];
static int16_t guard_results[6]; /* guard が見た、.pipe0〜.pipe2 への open と unlink の結果 */

static const char *pipe_file(uint8_t number)
{
    static char name[sizeof K_PIPE_PREFIX + 1];
    memcpy(name, K_PIPE_PREFIX, sizeof K_PIPE_PREFIX - 1);
    name[sizeof K_PIPE_PREFIX - 1] = (char)('0' + number);
    name[sizeof K_PIPE_PREFIX] = '\0';
    return name;
}

static void log_stage(const char *name)
{
    char    numbers[K_PIPE_COUNT + 1];
    uint8_t number;
    size_t  count = 0;
    size_t  used = strlen(app_log);
    for (number = 0; number < K_PIPE_COUNT; number++) {
        if (bios_test_fs_type(pipe_file(number)) != 0) {
            numbers[count++] = (char)('0' + number);
        }
    }
    numbers[count] = '\0';
    /* 足りなければ切れる（記録が比べる値と違って、テストが失敗する） */
    (void)snprintf(app_log + used, sizeof app_log - used, "%.16s:%s/%d ", name, numbers, bios_test_fs_open_handles());
}

static void copy_input(void)
{
    uint8_t buf[8];
    int16_t length;
    while ((length = k_read(0, buf, sizeof buf)) > 0) {
        (void)k_write(1, buf, (uint16_t)length);
    }
}

/*
 * 名前でふるまいを変えるアプリ:
 *   cat    FD 0 を終わりまで FD 1 に写す
 *   brk    Break のフラグを立ててから、引数を書く（段の最中の Ctrl-C。main の return の前）
 *   intr   program_exit(-EINTR)（Ctrl-C で終わった段）
 *   reopen FD 0〜2 を閉じて、/home/readme.txt・/out2・/dev/tty を開き直し、FD 0 を FD 1 に写す
 *   fill   FD 2 を閉じ、FD 2〜7 を /home/readme.txt で埋めて、もう一度記録する
 *   guard  FD 0・1 を閉じてから、.pipe0〜.pipe2 を、アプリのシステムコールの道（k_app_open・k_app_unlink）で、
 *          書くために作って閉じ、消す。結果を guard_results に置く
 *   ほか   引数を 1 行に 1 つ書いて、app_status を返す
 */
static uint16_t named_app(uint16_t argc, uint16_t argv)
{
    const char *name = (const char *)K_APP_PTR(peek16(argv));
    uint16_t    index;
    log_stage(name);
    if (strcmp(name, "cat") == 0) {
        copy_input();
        return 0;
    }
    if (strcmp(name, "intr") == 0) {
        program_exit(-EINTR);
        return 0; /* 来ない */
    }
    if (strcmp(name, "reopen") == 0) {
        (void)k_close(0);
        (void)k_close(1);
        (void)k_close(2);
        (void)k_open("/home/readme.txt", O_READ);
        (void)k_open("/out2", O_WRITE | O_CREATE | O_TRUNC);
        (void)k_open("/dev/tty", O_WRITE);
        copy_input();
        return 0;
    }
    if (strcmp(name, "fill") == 0) {
        (void)k_close(2);
        while (k_open("/home/readme.txt", O_READ) >= 0) {
        }
        log_stage(name);
        return 0;
    }
    if (strcmp(name, "guard") == 0) {
        uint8_t number;
        (void)k_close(0);
        (void)k_close(1);
        for (number = 0; number < 3; number++) {
            int16_t fd = k_app_open(pipe_file(number), O_WRITE | O_CREATE);
            guard_results[number * 2] = fd;
            if (fd >= 0) {
                (void)k_close((uint16_t)fd);
            }
            guard_results[number * 2 + 1] = k_app_unlink(pipe_file(number));
        }
        return 0;
    }
    if (strcmp(name, "brk") == 0) {
        bios_test_break_now();
    }
    for (index = 0; index < argc; index++) {
        const char *arg = (const char *)K_APP_PTR(peek16((uint16_t)(argv + index * 2u)));
        (void)shell_write(1, arg);
        (void)shell_write(1, "\n");
    }
    return app_status;
}

/* prepare_bin の状態に、/tmp と、名前でふるまいを変えるアプリを足す（起動はしない） */
static void prepare_pipes(void)
{
    prepare_bin(APP_BY_NAME);
    bios_test_fs_mkdir("/tmp");
    put_program("/bin/cat");
    put_program("/bin/brk");
    put_program("/bin/intr");
    put_program("/bin/reopen");
    put_program("/bin/fill");
    put_program("/bin/guard");
    app_log[0] = '\0';
}

static int session_pipes(const char *text)
{
    prepare_pipes();
    bios_test_type(text);
    return boot();
}

/* 行の終わりに、HostFS のハンドルも、FD 3〜7 も残っていない */
#define CHECK_NOTHING_LEFT()                                         \
    do {                                                             \
        uint16_t left_fd;                                            \
        CHECK_INT(bios_test_fs_open_handles(), 0);                   \
        for (left_fd = 3; left_fd < LRX_FD_MAX; left_fd++) {         \
            CHECK_INT(k_open("/dev/null", O_READ), (int16_t)left_fd); \
        }                                                            \
        for (left_fd = 3; left_fd < LRX_FD_MAX; left_fd++) {         \
            CHECK_INT(k_close(left_fd), 0);                          \
        }                                                            \
    } while (0)

/* first〜last の番号の一時ファイルが無い */
#define CHECK_NO_PIPES(first, last)                                  \
    do {                                                             \
        uint8_t pipe_number;                                         \
        for (pipe_number = (first); pipe_number <= (last); pipe_number++) { \
            CHECK_INT(bios_test_fs_type(pipe_file(pipe_number)), 0); \
        }                                                            \
    } while (0)

TEST(pipe_passes_the_output_to_the_next_stage)
{
    /* 前の段の FD 1 を一時ファイルに書き、次の段がそれを FD 0 で読む。最後の段は tty に出る */
    CHECK_INT(session_pipes("hello a 'b c' | cat\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello a 'b c' | cat\r\n"
                       "hello\r\n"
                       "a\r\n"
                       "b c\r\n" PROMPT);
    CHECK_STR(app_log, "hello:0/1 cat:0/1 ");
    CHECK_INT(bios_test_program()->calls, 2);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_UNLINK), 1);
    CHECK_INT(bios_test_fs_type("/tmp"), BIOS_TYPE_DIR);
    CHECK_NO_PIPES(0, 9);
    CHECK_NOTHING_LEFT();
}

TEST(pipe_with_builtins)
{
    /* 組み込みコマンドも段になる。標準入力を読まない組み込みコマンドは、前の段の出力を捨てる */
    CHECK_INT(session_pipes("echo x  y | cat\r"
                            "hello | echo z\r"
                            "pwd | cat | cat\r"
                            "help | cat\r"
                            "echo a | echo b | cat\r"),
              BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo x  y | cat\r\n"
                       "x y\r\n"
                PROMPT "hello | echo z\r\n"
                       "z\r\n"
                PROMPT "pwd | cat | cat\r\n"
                       "/\r\n"
                PROMPT "help | cat\r\n" HELP_TEXT
                PROMPT "echo a | echo b | cat\r\n"
                       "b\r\n" PROMPT);
    CHECK_STR(app_log, "cat:0/1 hello:0/1 cat:01/2 cat:1/1 cat:0/1 cat:1/1 ");
    CHECK_NO_PIPES(0, 9);
    CHECK_NOTHING_LEFT();
}

TEST(pipe_names_alternate_and_later_output_is_shorter)
{
    /* 読み終えた一時ファイルはすぐ消すので、4 段では .pipe0・.pipe1・.pipe0 になる。3 段目の出力は 1 段目より短く、
     * 古い中身は残らない（作るたびに O_TRUNC） */
    CHECK_INT(session_pipes("hello a b c | cat | cat | cat\r"
                            "hello long-argument | cat | hello s | cat\r"),
              BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello a b c | cat | cat | cat\r\n"
                       "hello\r\na\r\nb\r\nc\r\n"
                PROMPT "hello long-argument | cat | hello s | cat\r\n"
                       "hello\r\ns\r\n" PROMPT);
    CHECK_STR(app_log, "hello:0/1 cat:01/2 cat:01/2 cat:0/1 hello:0/1 cat:01/2 hello:01/2 cat:0/1 ");
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_UNLINK), 6);
    CHECK_NO_PIPES(0, 9);
    CHECK_NOTHING_LEFT();
}

TEST(pipe_with_redirections)
{
    /* 入力は最初の段の FD 0、出力は最後の段の FD 1。出力は最初の段の前に開き、前の段の間は保留する（FD の表に無い） */
    CHECK_INT(session_pipes("hello a | cat > /out\r"
                            "cat < /home/readme.txt | cat >> /out\r"
                            "< /home/readme.txt cat | hello x | cat > /out3\r"),
              BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello a | cat > /out\r\n"
                PROMPT "cat < /home/readme.txt | cat >> /out\r\n"
                PROMPT "< /home/readme.txt cat | hello x | cat > /out3\r\n" PROMPT);
    CHECK_FILE("/out", "hello\na\nhi\n");
    CHECK_FILE("/out3", "hello\nx\n");
    CHECK_STR(app_log, "hello:0/2 cat:0/2 cat:0/3 cat:0/2 cat:0/3 hello:01/3 cat:1/2 ");
    CHECK_NO_PIPES(0, 9);
    CHECK_NOTHING_LEFT();
}

TEST(pipe_redirection_errors_name_the_first_or_last_stage)
{
    /* < を開けなければ最初の段、>・>> を開けなければ最後の段の名前で出し、どの段も実行せず、一時ファイルも作らない */
    CHECK_INT(session_pipes("nosuch < /nosuch | hello\r"
                            "hello < /home | cat\r"
                            "hello | cat > /nosuch/out\r"
                            "hello | x | nosuch >> /home\r"
                            "hello < /home/readme.txt | cat > /home/readme.txt\r"
                            "hello < /nosuch | cat > /new\r"),
              BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "nosuch < /nosuch | hello\r\n"
                       "nosuch: No such file or directory\r\n"
                PROMPT "hello < /home | cat\r\n"
                       "hello: Is a directory\r\n"
                PROMPT "hello | cat > /nosuch/out\r\n"
                       "cat: No such file or directory\r\n"
                PROMPT "hello | x | nosuch >> /home\r\n"
                       "nosuch: Is a directory\r\n"
                PROMPT "hello < /home/readme.txt | cat > /home/readme.txt\r\n"
                       "cat: Resource busy\r\n"
                PROMPT "hello < /nosuch | cat > /new\r\n"
                       "hello: No such file or directory\r\n" PROMPT);
    CHECK_INT(bios_test_program()->calls, 0);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_STAT), 0);
    CHECK_NO_FILE("/new");
    CHECK_FILE("/home/readme.txt", "hi\n");
    CHECK_NO_PIPES(0, 9);
    CHECK_NOTHING_LEFT();
}

TEST(pipe_refuses_cd_and_reboot)
{
    /* 段が 2 つ以上の行の cd・reboot は、左から見て最初のものを断り、どの段も実行しない。リダイレクトも開かない。
     * 名前がちょうど cd・reboot のときだけ（引用符は取り除いた後で比べる。/ のある名前は外部コマンド） */
    CHECK_INT(session_pipes("echo a | cd /home\r"
                            "reboot | echo a\r"
                            "echo a | cd | reboot\r"
                            "echo a | 'reboot' x\r"
                            "nosuch < /nosuch | cd > /out\r"
                            "echo cd | echo reboot\r"
                            "echo a | /bin/cd\r"
                            "cd /home\r"),
              BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo a | cd /home\r\n"
                       "lrex: cd: not allowed in a pipeline\r\n"
                PROMPT "reboot | echo a\r\n"
                       "lrex: reboot: not allowed in a pipeline\r\n"
                PROMPT "echo a | cd | reboot\r\n"
                       "lrex: cd: not allowed in a pipeline\r\n"
                PROMPT "echo a | 'reboot' x\r\n"
                       "lrex: reboot: not allowed in a pipeline\r\n"
                PROMPT "nosuch < /nosuch | cd > /out\r\n"
                       "lrex: cd: not allowed in a pipeline\r\n"
                PROMPT "echo cd | echo reboot\r\n"
                       "reboot\r\n"
                PROMPT "echo a | /bin/cd\r\n"
                       "/bin/cd: No such file or directory\r\n"
                PROMPT "cd /home\r\n" PROMPT_HOME);
    CHECK_NO_FILE("/out");
    CHECK_INT(bios_test_program()->calls, 0);
    CHECK_NO_PIPES(0, 9);
    CHECK_NOTHING_LEFT();
}

TEST(pipe_stage_errors_do_not_stop_the_line)
{
    /* 無いコマンド・実行できないファイルの段は、1 段の行と同じ文を出し、次の段は動く（空の一時ファイルを読む）。
     * 終了コードは出さない */
    prepare_pipes();
    app_status = 3;
    bios_test_type("echo a | nosuch | cat\r"
                   "/home/readme.txt | hello x | cat\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo a | nosuch | cat\r\n"
                       "nosuch: No such file or directory\r\n"
                PROMPT "/home/readme.txt | hello x | cat\r\n"
                       "/home/readme.txt: Exec format error\r\n"
                       "hello\r\n"
                       "x\r\n" PROMPT);
    CHECK_STR(app_log, "cat:1/1 hello:01/2 cat:1/1 ");
    CHECK_NO_PIPES(0, 9);
    CHECK_NOTHING_LEFT();
}

TEST(pipe_skips_the_names_that_exist)
{
    /* 既にある名前（利用者のファイルとディレクトリ）は使わず、無い名前の最小を使う。中身も名前も変えない */
    prepare_pipes();
    bios_test_fs_put("/tmp/.pipe0", "user0", 5);
    bios_test_fs_mkdir("/tmp/.pipe1");
    bios_test_fs_put("/tmp/.pipe3", "user3", 5);
    bios_test_type("hello a | cat | cat\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello a | cat | cat\r\n"
                       "hello\r\na\r\n" PROMPT);
    CHECK_STR(app_log, "hello:0123/1 cat:01234/2 cat:0134/1 ");
    CHECK_FILE("/tmp/.pipe0", "user0");
    CHECK_INT(bios_test_fs_type("/tmp/.pipe1"), BIOS_TYPE_DIR);
    CHECK_FILE("/tmp/.pipe3", "user3");
    CHECK_NO_PIPES(4, 9);
    CHECK_INT(bios_test_fs_type("/tmp/.pipe2"), 0);
    CHECK_NOTHING_LEFT();
}

/* /tmp/.pipe0〜.pipe<last> に、利用者のファイル（中身は番号）を置く */
static void put_user_pipes(uint8_t last)
{
    uint8_t number;
    for (number = 0; number <= last; number++) {
        char data = (char)('0' + number);
        bios_test_fs_put(pipe_file(number), &data, 1);
    }
}

static void check_user_pipes(uint8_t last)
{
    uint8_t number;
    for (number = 0; number <= last; number++) {
        char data = (char)('0' + number);
        size_t               length = 0;
        const unsigned char *got = bios_test_fs_get(pipe_file(number), &length);
        CHECK(got != NULL && length == 1 && got[0] == (unsigned char)data);
    }
}

TEST(pipe_uses_the_last_free_names)
{
    /* .pipe0〜.pipe7 があれば、4 段の行は .pipe8・.pipe9・.pipe8 を使う */
    prepare_pipes();
    put_user_pipes(7);
    bios_test_type("hello a | cat | cat | cat\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello a | cat | cat | cat\r\n"
                       "hello\r\na\r\n" PROMPT);
    CHECK_STR(app_log, "hello:012345678/1 cat:0123456789/2 cat:0123456789/2 cat:012345678/1 ");
    check_user_pipes(7);
    CHECK_NO_PIPES(8, 9);
    CHECK_NOTHING_LEFT();
}

TEST(pipe_runs_out_of_names)
{
    /* 10 個の名前がすべてあれば lrex: pipe: File exists。2 段目で尽きれば、2 段目から実行しない */
    prepare_pipes();
    put_user_pipes(8);
    bios_test_type("hello a | cat | cat\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello a | cat | cat\r\n"
                       "lrex: pipe: File exists\r\n" PROMPT);
    CHECK_STR(app_log, "hello:0123456789/1 ");
    check_user_pipes(8);
    CHECK_NO_PIPES(9, 9);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_UNLINK), 1);
    CHECK_NOTHING_LEFT();

    prepare_pipes();
    put_user_pipes(9);
    bios_test_type("echo a | cat > /out\rhello\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "echo a | cat > /out\r\n"
                       "lrex: pipe: File exists\r\n"
                PROMPT "hello\r\n"
                       "hello\r\n" PROMPT);
    CHECK_FILE("/out", ""); /* 出力のファイルは、最初の段の前に開いた */
    check_user_pipes(9);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_UNLINK), 0);
    CHECK_INT(bios_test_program()->calls, 1); /* 1 段の行は、一時ファイルを使わない */
    CHECK_NOTHING_LEFT();
}

TEST(pipe_without_a_usable_tmp)
{
    /* /tmp が無ければ、作るところで ENOENT。/tmp がファイルなら、名前を選ぶところで ENOTDIR。どの段も実行しない */
    prepare_bin(APP_BY_NAME);
    app_log[0] = '\0';
    bios_test_type("hello | hello\rhello\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello | hello\r\n"
                       "lrex: pipe: No such file or directory\r\n"
                PROMPT "hello\r\n"
                       "hello\r\n" PROMPT);
    CHECK_STR(app_log, "hello:/0 ");
    CHECK_NOTHING_LEFT();

    prepare_bin(APP_BY_NAME);
    app_log[0] = '\0';
    bios_test_fs_put("/tmp", "", 0);
    bios_test_type("hello | hello\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello | hello\r\n"
                       "lrex: pipe: Not a directory\r\n" PROMPT);
    CHECK_STR(app_log, "");
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_STAT), 1);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_OPEN), 0);
    CHECK_NOTHING_LEFT();
}

TEST(pipe_file_errors_stop_the_line)
{
    /* 名前を選ぶ STAT・作る OPEN・読むために開く OPEN の誤り: lrex: pipe: <文>。その段と後の段を実行しない。
     * 保留の出力も、作った一時ファイルも、FD も残らない */
    struct {
        const char *line;
        int         command;
        int         skip;
        const char *log;
        int         unlinks;
    } cases[] = {
        {"hello | cat\r", BIOS_TEST_FS_STAT, 0, "", 0},
        {"hello | cat\r", BIOS_TEST_FS_OPEN, 0, "", 0},
        /* OPEN: .pipe0 を作る → /bin/hello → .pipe0 を読む */
        {"hello | cat\r", BIOS_TEST_FS_OPEN, 2, "hello:0/1 ", 1},
        /* OPEN: /out → .pipe0 を作る → /bin/hello → .pipe0 を読む */
        {"hello | cat > /out\r", BIOS_TEST_FS_OPEN, 3, "hello:0/2 ", 1},
        /* 2 段目で、読む .pipe0 を開いた後に .pipe1 を作れない: 後始末で .pipe0 を閉じてから消す */
        {"hello | cat | cat > /out\r", BIOS_TEST_FS_OPEN, 4, "hello:0/2 ", 1},
        /* STAT: .pipe0 → /bin/hello（ローダーが開く前と後の 2 回）→ .pipe0（2 段目。もうある）: 2 段目で名前を選べない */
        {"hello | cat | cat\r", BIOS_TEST_FS_STAT, 3, "hello:0/1 ", 1},
    };
    size_t index;
    for (index = 0; index < sizeof cases / sizeof cases[0]; index++) {
        char expected[256];
        prepare_pipes();
        bios_test_fs_inject(cases[index].command, cases[index].skip, -EIO);
        bios_test_type(cases[index].line);
        CHECK_INT(boot(), BIOS_TEST_WAITING);
        snprintf(expected, sizeof expected, PROMPT "%.*s\r\nlrex: pipe: I/O error\r\n" PROMPT,
                 (int)strlen(cases[index].line) - 1, cases[index].line);
        CHECK_SHELL_TEXT(expected);
        CHECK_STR(app_log, cases[index].log);
        CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_UNLINK), cases[index].unlinks);
        CHECK_NO_PIPES(0, 9);
        CHECK_NOTHING_LEFT();
    }
}

TEST(pipe_file_left_open_by_a_close_error)
{
    /* 読み終えた .pipe0 の CLOSE が失敗（HostFS のハンドルが残る）: 消すのは EBUSY で、文を 1 回出して先へ進む。
     * .pipe0 は忘れ、3 段目の出力は .pipe2 になる。行の終わりにやり直さない（AD-23 の例） */
    prepare_pipes();
    /* CLOSE: /bin/hello → .pipe0（書く）→ /bin/cat → .pipe0（読む） */
    bios_test_fs_inject(BIOS_TEST_FS_CLOSE, 3, -EIO);
    bios_test_type("hello a | cat | cat | cat\rhello b | cat\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello a | cat | cat | cat\r\n"
                       "lrex: pipe: Resource busy\r\n"
                       "hello\r\na\r\n"
                PROMPT "hello b | cat\r\n"
                       "hello\r\nb\r\n" PROMPT);
    CHECK_STR(app_log, "hello:0/1 cat:01/2 cat:012/3 cat:02/2 hello:01/2 cat:01/2 ");
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_UNLINK), 4);
    CHECK_FILE("/tmp/.pipe0", "hello\na\n");
    CHECK_NO_PIPES(1, 9);
    CHECK_INT(bios_test_fs_open_handles(), 1);
    /* .pipe0 は、もう守られていない（アプリの道で開くと HostFS まで届き、残った書き手が無いので開ける） */
    CHECK_INT(k_app_open("/tmp/.pipe0", O_READ), 3);
    CHECK_INT(k_close(3), 0);
    /* 読むだけの open は SC-29 が見ないので、消すことでも確かめる: カーネルは断らずに HostFS へ送り（UNLINK が 1 回
     * 増える）、残ったハンドルで EBUSY になる（印が残っていれば、HostFS に何も送らずに EBUSY を返す） */
    CHECK_INT(k_app_unlink("/tmp/.pipe0"), -EBUSY);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_UNLINK), 5);
    /* reboot の後（起動の RESET がハンドルを閉じる）は、アプリの道（rm と同じ unlink）で消せる（要件 TST-02 の 11） */
    bios_test_type("reboot\r");
    CHECK_INT(boot(), BIOS_TEST_REBOOT);
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_INT(bios_test_fs_open_handles(), 0);
    CHECK_INT(k_app_unlink("/tmp/.pipe0"), 0);
}

TEST(pipe_output_left_open_by_a_close_error)
{
    /* 1 段目の出力の .pipe0 の CLOSE が失敗（書き手が残る）: 2 段目は .pipe0 を読むために開けず（EBUSY）、
     * 行の終わりに消すのも EBUSY。文は 2 回 */
    prepare_pipes();
    /* CLOSE: /bin/hello → .pipe0（書く） */
    bios_test_fs_inject(BIOS_TEST_FS_CLOSE, 1, -EIO);
    bios_test_type("hello a | cat\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello a | cat\r\n"
                       "lrex: pipe: Resource busy\r\n"
                       "lrex: pipe: Resource busy\r\n" PROMPT);
    CHECK_STR(app_log, "hello:0/1 ");
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_UNLINK), 1);
    CHECK_FILE("/tmp/.pipe0", "hello\na\n");
    CHECK_INT(bios_test_fs_open_handles(), 1);
    /* 印は消えている: アプリの道の unlink は HostFS まで届き（UNLINK が 1 回増える）、残った書き手で EBUSY */
    CHECK_INT(k_app_unlink("/tmp/.pipe0"), -EBUSY);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_UNLINK), 2);
    /* reboot の後は、アプリの道で消せる */
    bios_test_type("reboot\r");
    CHECK_INT(boot(), BIOS_TEST_REBOOT);
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_INT(bios_test_fs_open_handles(), 0);
    CHECK_INT(k_app_unlink("/tmp/.pipe0"), 0);
}

TEST(pipe_stages_may_reopen_their_fds)
{
    /* 前の段が FD 0〜2 を閉じて開き直しても、次の段の標準入力と、保留の出力は正しい */
    CHECK_INT(session_pipes("hello a | reopen | cat > /out\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello a | reopen | cat > /out\r\n" PROMPT);
    CHECK_STR(app_log, "hello:0/2 reopen:01/3 cat:1/2 ");
    CHECK_FILE("/out2", "hi\n");
    CHECK_FILE("/out", "");
    CHECK_NO_PIPES(0, 9);
    CHECK_NOTHING_LEFT();
}

TEST(pipe_with_nine_handles)
{
    /* 前の段が FD 2〜7 もファイルで埋めると、HostFS のハンドルは 9 個（FD の 8 個と保留の出力）。終わった後に、
     * 同じ出力のファイルを書くために開ける（保留のハンドルが漏れていない） */
    CHECK_INT(session_pipes("hello | fill | cat > /out\recho again > /out\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello | fill | cat > /out\r\n"
                PROMPT "echo again > /out\r\n" PROMPT);
    CHECK_STR(app_log, "hello:0/2 fill:01/3 fill:01/9 cat:1/2 ");
    CHECK_FILE("/out", "again\n");
    CHECK_NO_PIPES(0, 9);
    CHECK_NOTHING_LEFT();
}

/* guard_results が expected（6 個）と同じ */
#define CHECK_GUARD(expected)                                     \
    do {                                                          \
        size_t guard_index;                                       \
        for (guard_index = 0; guard_index < 6; guard_index++) {   \
            CHECK_INT(guard_results[guard_index], (expected)[guard_index]); \
        }                                                         \
    } while (0)

TEST(pipe_files_are_guarded_while_in_use)
{
    /* 段のアプリは、使用中の一時ファイル（読むものと書くもの）を、FD 0・1 を閉じた後も、書くために開けず、消せない
     * （SC-29）。消すのを試した後と、行の終わりの後は守らない。使っていない名前は守らない。
     * guard は FD 0・1 を閉じているので、作れたときの FD は 0 */
    static const int16_t middle[] = {-EBUSY, -EBUSY, -EBUSY, -EBUSY, 0, 0};
    static const int16_t last[] = {0, 0, -EBUSY, -EBUSY, 0, 0};
    static const int16_t alone[] = {0, 0, 0, 0, 0, 0};
    int unlinks;
    CHECK_INT(session_pipes("hello | guard | cat\r"), BIOS_TEST_WAITING);
    CHECK_GUARD(middle);
    CHECK_STR(app_log, "hello:0/1 guard:01/2 cat:1/1 ");
    unlinks = bios_test_fs_calls(BIOS_TEST_FS_UNLINK);
    CHECK_INT(unlinks, 1 + 2); /* guard の .pipe2 と、シェルの 2 つ（守られた unlink は HostFS に届かない） */
    CHECK_NO_PIPES(0, 9);

    CHECK_INT(session_pipes("hello | cat | guard\r"), BIOS_TEST_WAITING);
    CHECK_GUARD(last);
    CHECK_NO_PIPES(0, 9);

    CHECK_INT(session_pipes("hello | guard | cat\rguard\r"), BIOS_TEST_WAITING);
    CHECK_GUARD(alone);
    CHECK_NO_PIPES(0, 9);
    CHECK_NOTHING_LEFT();
}

TEST(pipe_break_between_stages)
{
    /* 段の最中（main の return の前）に来た Break: シェルが次の段の前に気づき、^C を 1 回出して受信を捨て、残りの段を
     * 実行しない。一時ファイルは残らない。後始末の後に届いた受信は残る */
    prepare_pipes();
    bios_test_type("brk | cat | hello\rlost");
    bios_test_type("pwd\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "brk | cat | hello\r\n"
                       "^C\r\n"
                PROMPT "pwd\r\n"
                       "/\r\n" PROMPT);
    CHECK_STR(app_log, "brk:0/1 ");
    CHECK_INT(bios_test_cancel_count(), 1);
    CHECK_INT(bios_test_break_flag(), 0);
    CHECK_NO_PIPES(0, 9);
    CHECK_NOTHING_LEFT();

    /* 後ろの段が組み込みコマンドでも同じ。保留の出力は、最初の段の前に作られ、閉じられる */
    prepare_pipes();
    bios_test_type("brk | echo a > /out\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "brk | echo a > /out\r\n"
                       "^C\r\n" PROMPT);
    CHECK_FILE("/out", "");
    CHECK_INT(bios_test_cancel_count(), 1);
    CHECK_NO_PIPES(0, 9);
    CHECK_NOTHING_LEFT();
}

TEST(pipe_break_after_the_last_stage)
{
    /* 最後の段の後に残った Break は、次の行の入力が扱う（1 段の行と同じ。^C は 1 回） */
    prepare_pipes();
    bios_test_type("hello | brk x\r");
    bios_test_type("pwd\r");
    CHECK_INT(boot(), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello | brk x\r\n"
                       "brk\r\n"
                       "x\r\n"
                PROMPT "^C\r\n"
                PROMPT "pwd\r\n"
                       "/\r\n" PROMPT);
    CHECK_INT(bios_test_cancel_count(), 1);
    CHECK_NO_PIPES(0, 9);
    CHECK_NOTHING_LEFT();
}

TEST(pipe_stage_ended_by_ctrl_c)
{
    /* -EINTR で終わった段（^C は、気づいたところが出す。SC-16）: シェルは文を出さず、残りの段を実行しない。
     * 読み終えた一時ファイルと、書かれた一時ファイルの両方を消す */
    CHECK_INT(session_pipes("hello | intr | hello x\rintr | cat\rpwd\r"), BIOS_TEST_WAITING);
    CHECK_SHELL(PROMPT "hello | intr | hello x\r\n"
                PROMPT "intr | cat\r\n"
                PROMPT "pwd\r\n"
                       "/\r\n" PROMPT);
    CHECK_STR(app_log, "hello:0/1 intr:01/2 intr:0/1 ");
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_UNLINK), 3);
    CHECK_INT(bios_test_cancel_count(), 0);
    CHECK_NO_PIPES(0, 9);
    CHECK_NOTHING_LEFT();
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
    return builtin_run(parsed.argc, parsed.argv);
}

/* FD を閉じて、path を書くために開き直す（空いている最小の番号に入るので、同じ番号になる）。 */
static void file_to_fd(uint16_t fd, const char *path)
{
    CHECK_INT(k_close(fd), 0);
    CHECK_INT(k_open(path, O_WRITE | O_CREATE | O_TRUNC), fd);
}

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
    /* 引数の間の空白で失敗しても、同じ（空きが 2 バイト） */
    prepare();
    file_to_fd(1, "/out");
    bios_test_fs_set_capacity(3 + 2);
    CHECK_INT(builtin("echo ab cd"), -ENOSPC);
    CHECK_INT(bios_test_fs_calls(BIOS_TEST_FS_WRITE), 2);
    CHECK_INT(k_close(1), 0);
    CHECK_FILE("/out", "ab");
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
    CHECK_INT(builtin("echo 255"), 0); /* Phase 4 Step 3 から（Phase 3 までは ENOSYS） */
    CHECK_INT(bios_test_led(), 255);
    CHECK_INT(builtin("echo 256"), -EINVAL); /* LED を変えない（docs/syscall.md の 4.3） */
    CHECK_INT(builtin("echo 1 2"), -EINVAL);
    CHECK_INT(builtin("pwd"), -EINVAL);
    CHECK_INT(builtin("echo"), 0); /* 空の行 */
    CHECK_INT(bios_test_led(), 255);
    CHECK_INT(bios_test_led_writes(), 1);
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
    RUN(unknown_command_with_storage_is_not_found);
    RUN(command_names_are_case_sensitive_and_exact);
    RUN(quoted_command_name);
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
    RUN(external_command_from_bin);
    RUN(builtins_come_before_bin);
    RUN(names_with_a_slash_are_paths);
    RUN(external_command_errors);
    RUN(external_command_with_the_longest_name);
    RUN(external_command_without_storage);
    RUN(exit_codes_are_not_shown);
    RUN(interrupted_program_prints_nothing);
    RUN(fds_are_restored_after_an_external_command);
    RUN(redirect_the_output_of_builtins);
    RUN(redirect_truncates_and_takes_quoted_and_relative_names);
    RUN(redirect_the_input_of_builtins);
    RUN(redirect_errors_run_nothing);
    RUN(redirect_one_writer);
    RUN(redirect_before_looking_for_the_command);
    RUN(reboot_with_a_redirection);
    RUN(redirect_without_storage_and_to_devices);
    RUN(redirect_write_errors_of_builtins);
    RUN(redirect_close_errors_are_not_shown);
    RUN(redirect_external_commands);
    RUN(redirect_onto_the_program_itself);
    RUN(redirect_failure_after_the_input);
    RUN(pipe_passes_the_output_to_the_next_stage);
    RUN(pipe_with_builtins);
    RUN(pipe_names_alternate_and_later_output_is_shorter);
    RUN(pipe_with_redirections);
    RUN(pipe_redirection_errors_name_the_first_or_last_stage);
    RUN(pipe_refuses_cd_and_reboot);
    RUN(pipe_stage_errors_do_not_stop_the_line);
    RUN(pipe_skips_the_names_that_exist);
    RUN(pipe_uses_the_last_free_names);
    RUN(pipe_runs_out_of_names);
    RUN(pipe_without_a_usable_tmp);
    RUN(pipe_file_errors_stop_the_line);
    RUN(pipe_file_left_open_by_a_close_error);
    RUN(pipe_output_left_open_by_a_close_error);
    RUN(pipe_stages_may_reopen_their_fds);
    RUN(pipe_with_nine_handles);
    RUN(pipe_files_are_guarded_while_in_use);
    RUN(pipe_break_between_stages);
    RUN(pipe_break_after_the_last_stage);
    RUN(pipe_stage_ended_by_ctrl_c);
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
