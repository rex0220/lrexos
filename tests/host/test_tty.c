/* SPDX-License-Identifier: MIT */
/*
 * tty のテスト（kernel/tty.c）。docs/syscall.md の 4.2・6 章（SC-14、SC-16、SC-18）、
 * 要件 CON-02〜CON-06。テスト用の BIOS（bios_test.c）で、入力とBreak を起こす。
 */
#include <lrexos/bios.h>
#include <lrexos/errno.h>

#include "../../kernel/kernel.h"
#include "bios_test.h"
#include "test.h"

#define WAITING (-999) /* 入力を使い切っても、tty が待ち続けた */

static char    line[K_LINE_MAX + 1];
static uint8_t buffer[300];

static void start(void)
{
    bios_test_reset();
    tty_init();
    memset(line, '#', sizeof line);
    memset(buffer, '#', sizeof buffer);
}

#define UNEXPECTED (-998) /* tty が、再起動か停止を呼んだ（tty は、どちらも呼ばないはず） */

static int read_line(void)
{
    switch (setjmp(bios_test_return)) {
    case 0:
        return tty_read_line(line);
    case BIOS_TEST_WAITING:
        return WAITING;
    default:
        return UNEXPECTED;
    }
}

/* 予期しない RST の番地の表示（AD-04）に使う。4 桁と NUL だけを書く */
TEST(format_hex16)
{
    static const struct {
        uint16_t    value;
        const char *text;
    } cases[] = {{0x0000, "0000"}, {0x1A2F, "1A2F"}, {0x9FFF, "9FFF"}, {0xB0C4, "B0C4"}, {0xFFFF, "FFFF"}};
    size_t i;
    char   text[6];

    for (i = 0; i < sizeof cases / sizeof cases[0]; i++) {
        memset(text, '#', sizeof text);
        k_format_hex16(cases[i].value, text);
        CHECK(memcmp(text, cases[i].text, 5) == 0);
        CHECK_INT(text[5], '#');
    }
}

static int read_bytes(uint16_t len)
{
    switch (setjmp(bios_test_return)) {
    case 0:
        return tty_read(buffer, len);
    case BIOS_TEST_WAITING:
        return WAITING;
    default:
        return UNEXPECTED;
    }
}

#define CHECK_OUTPUT(expected) CHECK_BYTES(bios_test_output(), bios_test_output_length(), expected)

/* ---- 出力（要件 CON-02）---- */

TEST(write_adds_cr_before_lf)
{
    static const uint8_t text[] = {'a', '\n', 'b', '\n', '\n'};
    start();
    CHECK_INT(tty_write(text, sizeof text), 5);
    CHECK_OUTPUT("a\r\nb\r\n\r\n");
}

TEST(write_keeps_other_bytes)
{
    static const uint8_t bytes[] = {0x00, '\r', 0x7F, 0x80, 0xFF, '\t'};
    start();
    CHECK_INT(tty_write(bytes, sizeof bytes), 6);
    CHECK_OUTPUT("\x00\r\x7F\x80\xFF\t");
    bios_test_clear_output();
    CHECK_INT(tty_write(bytes, 0), 0);
    CHECK_INT(bios_test_output_length(), 0);
}

TEST(puts_writes_a_string)
{
    start();
    tty_puts("ok\n");
    CHECK_OUTPUT("ok\r\n");
}

/* ---- 行の入力（要件 CON-03）---- */

TEST(line_is_echoed_and_returned_without_newline)
{
    start();
    bios_test_type("abc\r");
    CHECK_INT(read_line(), 3);
    CHECK(strcmp(line, "abc") == 0);
    CHECK_OUTPUT("abc\r\n");
}

TEST(empty_line)
{
    start();
    bios_test_type("\r");
    CHECK_INT(read_line(), 0);
    CHECK(line[0] == '\0');
    CHECK_OUTPUT("\r\n");
}

TEST(waits_until_newline)
{
    start();
    bios_test_type("abc");
    CHECK_INT(read_line(), WAITING);
    CHECK_OUTPUT("abc");
}

TEST(cr_lf_and_crlf_are_one_newline)
{
    start();
    bios_test_type("a\rb\nc\r\nd\r");
    CHECK_INT(read_line(), 1);
    CHECK(strcmp(line, "a") == 0);
    CHECK_INT(read_line(), 1);
    CHECK(strcmp(line, "b") == 0);
    CHECK_INT(read_line(), 1);
    CHECK(strcmp(line, "c") == 0);
    CHECK_INT(read_line(), 1); /* CR LF の LF は、空の行にならない */
    CHECK(strcmp(line, "d") == 0);
    CHECK_OUTPUT("a\r\nb\r\nc\r\nd\r\n");
}

TEST(lf_after_cr_may_arrive_later)
{
    start();
    bios_test_type("a\r");
    bios_test_type("\nb\r");
    CHECK_INT(read_line(), 1);
    CHECK_INT(read_line(), 1); /* 遅れて届いた LF は捨てる */
    CHECK(strcmp(line, "b") == 0);
    CHECK_OUTPUT("a\r\nb\r\n");
}

TEST(only_one_lf_is_dropped_after_cr)
{
    start();
    bios_test_type("\r\n\n\r\r");
    CHECK_INT(read_line(), 0); /* CR */
    CHECK_INT(read_line(), 0); /* 2 つ目の LF（1 つ目は CR LF の LF） */
    CHECK_INT(read_line(), 0); /* CR */
    CHECK_INT(read_line(), 0); /* CR */
    CHECK_INT(read_line(), WAITING);
    CHECK_OUTPUT("\r\n\r\n\r\n\r\n");
}

TEST(cr_mark_is_cleared_by_another_character)
{
    start();
    bios_test_type("\rx\n\n");
    CHECK_INT(read_line(), 0);
    CHECK_INT(read_line(), 1); /* x の後の LF は、改行 */
    CHECK(strcmp(line, "x") == 0);
    CHECK_INT(read_line(), 0);
}

TEST(backspace_and_delete_erase_one_character)
{
    start();
    bios_test_type("abc\x08\x7F" "d\r");
    CHECK_INT(read_line(), 2);
    CHECK(strcmp(line, "ad") == 0);
    CHECK_OUTPUT("abc\b \b\b \bd\r\n");
}

TEST(backspace_on_empty_line_does_nothing)
{
    start();
    bios_test_type("\x08\x7F" "a\x08\x08" "b\r");
    CHECK_INT(read_line(), 1);
    CHECK(strcmp(line, "b") == 0);
    CHECK_OUTPUT("a\b \bb\r\n");
}

TEST(line_is_limited_to_127_characters)
{
    char   text[131];
    size_t index;
    start();
    for (index = 0; index < 127; index++) {
        text[index] = 'x';
    }
    text[127] = 'y'; /* 受け付けない。エコーもしない */
    text[128] = 'z';
    text[129] = '\r';
    bios_test_input(text, 130);
    CHECK_INT(read_line(), 127);
    CHECK_INT(strlen(line), 127);
    CHECK(line[126] == 'x');
    CHECK_INT(bios_test_output_length(), 127 + 2);
}

TEST(room_returns_after_erasing)
{
    char   text[131];
    size_t index;
    start();
    for (index = 0; index < 127; index++) {
        text[index] = 'x';
    }
    text[127] = 'y';    /* 捨てる */
    text[128] = '\x08'; /* 127 文字目を消す */
    text[129] = 'q';    /* 入る */
    text[130] = '\r';
    bios_test_input(text, 131);
    CHECK_INT(read_line(), 127);
    CHECK(line[126] == 'q');
}

TEST(tab_and_high_bytes_are_characters)
{
    start();
    bios_test_input("a\tb\x80\xE3\x81\x82\xFF\r", 9);
    CHECK_INT(read_line(), 8);
    CHECK(memcmp(line, "a\tb\x80\xE3\x81\x82\xFF", 9) == 0);
    CHECK_OUTPUT("a\tb\x80\xE3\x81\x82\xFF\r\n");
}

TEST(other_control_characters_are_ignored)
{
    start();
    bios_test_input("a\x00\x01\x03\x07\x0B\x0C\x1B\x1F" "b\r", 11);
    CHECK_INT(read_line(), 2);
    CHECK(strcmp(line, "ab") == 0);
    CHECK_OUTPUT("ab\r\n");
    CHECK_INT(bios_test_cancel_count(), 0); /* Break のフラグが無い 0x03 は、Ctrl-C ではない */
}

/* ---- Ctrl-D（要件 CON-04）---- */

TEST(shell_line_ignores_ctrl_d)
{
    start();
    bios_test_type("\x04" "a\x04" "b\r");
    CHECK_INT(read_line(), 2);
    CHECK(strcmp(line, "ab") == 0);
    CHECK_OUTPUT("ab\r\n");
}

TEST(read_returns_eof_for_ctrl_d_at_line_start)
{
    start();
    bios_test_type("\x04");
    bios_test_type("a\x04" "b\r");
    CHECK_INT(read_bytes(100), 0); /* EOF */
    CHECK_INT(bios_test_output_length(), 0);
    CHECK_INT(read_bytes(100), 3); /* EOF は残らない。行の途中の Ctrl-D は無視する */
    CHECK(memcmp(buffer, "ab\n", 3) == 0);
}

/* ---- アプリの read（SC-14）---- */

TEST(read_returns_a_line_with_lf)
{
    start();
    bios_test_type("hello\r\n");
    CHECK_INT(read_bytes(100), 6);
    CHECK(memcmp(buffer, "hello\n", 6) == 0);
    CHECK(buffer[6] == '#');
    CHECK_OUTPUT("hello\r\n");
}

TEST(short_reads_return_the_rest_without_waiting)
{
    start();
    bios_test_type("hello\r");
    CHECK_INT(read_bytes(2), 2);
    CHECK(memcmp(buffer, "he", 2) == 0);
    CHECK(buffer[2] == '#');
    CHECK_INT(read_bytes(3), 3);
    CHECK(memcmp(buffer, "llo", 3) == 0);
    CHECK_INT(read_bytes(100), 1);
    CHECK(buffer[0] == '\n');
    CHECK_INT(read_bytes(100), WAITING); /* 読み残しが無くなったら、次の行を待つ */
}

TEST(read_returns_one_line_at_most)
{
    start();
    bios_test_type("a\nbc\n");
    CHECK_INT(read_bytes(100), 2);
    CHECK(memcmp(buffer, "a\n", 2) == 0);
    CHECK_INT(read_bytes(100), 3);
    CHECK(memcmp(buffer, "bc\n", 3) == 0);
}

TEST(read_of_zero_bytes_does_not_wait)
{
    start();
    CHECK_INT(read_bytes(0), 0);
    bios_test_type("ab\r");
    CHECK_INT(read_bytes(1), 1);
    CHECK_INT(read_bytes(0), 0); /* 読み残しも進めない */
    CHECK_INT(read_bytes(100), 2);
    CHECK(memcmp(buffer, "b\n", 2) == 0);
}

TEST(read_of_a_full_line)
{
    char   text[128];
    size_t index;
    start();
    for (index = 0; index < 127; index++) {
        text[index] = 'x';
    }
    text[127] = '\r';
    bios_test_input(text, 128);
    CHECK_INT(read_bytes(300), 128);
    CHECK(buffer[126] == 'x');
    CHECK(buffer[127] == '\n');
    CHECK(buffer[128] == '#');
}

TEST(discard_drops_the_rest_but_keeps_the_cr_mark)
{
    start();
    bios_test_type("abc\r");
    bios_test_type("\ndef\r");
    CHECK_INT(read_bytes(1), 1);
    tty_discard(); /* プログラムの終わりの後始末 */
    CHECK_INT(read_line(), 3); /* 読み残しの bc は来ない。遅れた LF も、空の行にならない */
    CHECK(strcmp(line, "def") == 0);
}

TEST(cr_mark_is_shared_by_shell_and_program)
{
    start();
    bios_test_type("cat\r");
    bios_test_type("\nx\r");
    CHECK_INT(read_line(), 3);  /* シェルが CR で行を受ける */
    CHECK_INT(read_bytes(100), 2); /* 遅れた LF は、アプリの最初の read が捨てる */
    CHECK(memcmp(buffer, "x\n", 2) == 0);
}

/* ---- Ctrl-C（要件 CON-05、SC-16）---- */

TEST(break_discards_the_line)
{
    start();
    bios_test_type("abc");
    bios_test_break(1);
    bios_test_type("ok\r");
    CHECK_INT(read_line(), -EINTR);
    CHECK_OUTPUT("abc^C\r\n");
    CHECK_INT(bios_test_cancel_count(), 1);
    CHECK_INT(bios_test_break_flag(), 0);
    CHECK_INT(bios_test_unread(), 0);
    bios_test_clear_output();
    CHECK_INT(read_line(), 2); /* 捨てた abc は残っていない */
    CHECK(strcmp(line, "ok") == 0);
    CHECK_OUTPUT("ok\r\n");
}

TEST(break_discards_characters_typed_before_it)
{
    start();
    bios_test_input_with_break("lost\r", 5); /* 読まれないうちに Ctrl-C */
    CHECK_INT(read_line(), -EINTR);
    CHECK_OUTPUT("^C\r\n");
    CHECK_INT(bios_test_unread(), 0);
    CHECK_INT(read_line(), WAITING);
}

TEST(break_without_the_character)
{
    start();
    bios_test_type("ab");
    bios_test_break(0); /* 受信 FIFO が満杯で、0x03 が入らなかった */
    CHECK_INT(read_line(), -EINTR);
    CHECK_OUTPUT("ab^C\r\n");
    CHECK_INT(bios_test_break_flag(), 0);
}

TEST(break_twice)
{
    start();
    bios_test_break(1);
    bios_test_break(1);
    bios_test_type("a\r");
    CHECK_INT(read_line(), -EINTR);
    CHECK_INT(read_line(), -EINTR);
    CHECK_INT(read_line(), 1);
    CHECK_OUTPUT("^C\r\n^C\r\na\r\n");
}

TEST(break_during_read_discards_everything)
{
    start();
    bios_test_type("ab");
    bios_test_break(1);
    bios_test_type("cd\r");
    CHECK_INT(read_bytes(100), -EINTR);
    CHECK_OUTPUT("ab^C\r\n");
    CHECK_INT(read_bytes(100), 3);
    CHECK(memcmp(buffer, "cd\n", 3) == 0);
}

TEST(interrupt_clears_the_line_buffer_and_the_cr_mark)
{
    start();
    bios_test_type("abc\r");
    CHECK_INT(read_bytes(1), 1);
    tty_interrupt(); /* システムコールの入口で Ctrl-C に気づいた場合（Phase 3） */
    CHECK_OUTPUT("abc\r\n^C\r\n");
    CHECK_INT(bios_test_cancel_count(), 1);
    bios_test_type("\nx\r");
    CHECK_INT(read_bytes(100), 1); /* 読み残しは無い。CR の印も消えたので、LF は空の行 */
    CHECK(buffer[0] == '\n');
    CHECK_INT(read_bytes(100), 2);
    CHECK(memcmp(buffer, "x\n", 2) == 0);
}

TEST(init_clears_the_state)
{
    start();
    bios_test_type("abc\r");
    CHECK_INT(read_bytes(1), 1);
    tty_init();
    bios_test_type("\n");
    CHECK_INT(read_bytes(100), 1); /* 読み残しも、CR の印も無い */
    CHECK(buffer[0] == '\n');
}

/* ---- テスト用の BIOS そのもの（docs/bios.md の 8 章）---- */

/* 戻らない BIOS の関数を呼び、テストへ戻った理由（setjmp の値）を返す。戻ってきてしまったら 0。 */
static int reason_of(void (*call)(void))
{
    switch (setjmp(bios_test_return)) {
    case 0:
        call();
        return 0;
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

/* 戻った理由（入力を待ち続けた・再起動・停止）を、setjmp の値で区別できる。 */
TEST(test_bios_tells_waiting_from_reboot_and_halt)
{
    start();
    CHECK_INT(read_line(), WAITING); /* 入力が無い: tty は待ち続ける */
    CHECK_INT(reason_of(bios_reboot), BIOS_TEST_REBOOT);
    CHECK_INT(reason_of(bios_halt), BIOS_TEST_HALT);
    CHECK(WAITING != UNEXPECTED);
}

/* LED は、書いた値と回数を記録する。DIP は、テストが決めた値を返す。 */
TEST(test_bios_records_led_and_returns_dip)
{
    start();
    CHECK_INT(bios_test_led_writes(), 0);
    CHECK_INT(bios_test_led(), 0);
    CHECK_INT(bios_dip_read(), 0);

    bios_led_write(0x5A);
    bios_led_write(0xFF);
    CHECK_INT(bios_test_led(), 0xFF);
    CHECK_INT(bios_test_led_writes(), 2);

    bios_test_set_dip(0xA5);
    CHECK_INT(bios_dip_read(), 0xA5);

    bios_test_reset();
    CHECK_INT(bios_test_led(), 0);
    CHECK_INT(bios_test_led_writes(), 0);
    CHECK_INT(bios_dip_read(), 0);
}

int main(void)
{
    RUN(format_hex16);
    RUN(write_adds_cr_before_lf);
    RUN(write_keeps_other_bytes);
    RUN(puts_writes_a_string);
    RUN(line_is_echoed_and_returned_without_newline);
    RUN(empty_line);
    RUN(waits_until_newline);
    RUN(cr_lf_and_crlf_are_one_newline);
    RUN(lf_after_cr_may_arrive_later);
    RUN(only_one_lf_is_dropped_after_cr);
    RUN(cr_mark_is_cleared_by_another_character);
    RUN(backspace_and_delete_erase_one_character);
    RUN(backspace_on_empty_line_does_nothing);
    RUN(line_is_limited_to_127_characters);
    RUN(room_returns_after_erasing);
    RUN(tab_and_high_bytes_are_characters);
    RUN(other_control_characters_are_ignored);
    RUN(shell_line_ignores_ctrl_d);
    RUN(read_returns_eof_for_ctrl_d_at_line_start);
    RUN(read_returns_a_line_with_lf);
    RUN(short_reads_return_the_rest_without_waiting);
    RUN(read_returns_one_line_at_most);
    RUN(read_of_zero_bytes_does_not_wait);
    RUN(read_of_a_full_line);
    RUN(discard_drops_the_rest_but_keeps_the_cr_mark);
    RUN(cr_mark_is_shared_by_shell_and_program);
    RUN(break_discards_the_line);
    RUN(break_discards_characters_typed_before_it);
    RUN(break_without_the_character);
    RUN(break_twice);
    RUN(break_during_read_discards_everything);
    RUN(interrupt_clears_the_line_buffer_and_the_cr_mark);
    RUN(init_clears_the_state);
    RUN(test_bios_tells_waiting_from_reboot_and_halt);
    RUN(test_bios_records_led_and_returns_dip);
    return test_finish("test_tty");
}
