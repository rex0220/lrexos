/* SPDX-License-Identifier: MIT */
/*
 * 起動からシェルまでのテスト（kernel/main.c、shell/）。テスト用の BIOS で、kmain を動かす。
 * docs/architecture.md の 3.1・3.2・3.7、AD-18〜AD-20。
 * 要件 BOOT-01〜BOOT-04、SH-02〜SH-05、CMD-01、ERR-03、BSP-05（共通の部分が、別の BIOS でも動く）。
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

#define HELP_TEXT                                   \
    "Built-in commands:\r\n"                        \
    "  help            show this help\r\n"          \
    "  echo [arg...]   print the arguments\r\n"     \
    "  reboot          restart the OS\r\n"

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
    return test_finish("test_shell");
}
