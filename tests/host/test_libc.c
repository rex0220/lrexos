/* SPDX-License-Identifier: MIT */
/*
 * libc の C の関数のテスト（docs/syscall.md の 7 章、SC-10、SC-21、SC-23、SC-30。要件 SYS-07、ERR-03）。
 *
 * libc のソースは、名前を libc_<名前> に変えてコンパイルしてある（tests/host/libc_names.h）。lrx_syscall は、この
 * ファイルのテスト用の関数に差し替える: 渡された引数のブロックを記録し、決めておいた結果を順に返す。
 *
 * ホストのポインタは 16 ビットより長いので、ブロックの番地（a0〜a2）は、ポインタの下位 16 ビットと比べる。
 * 書いたバイトの中身（": " や改行）は、Z80 の実行テスト（tests/z80/abi.test.ts・commands.test.ts）が確かめる。
 */
#include "test.h"

#include <setjmp.h>
#include <stdint.h>

#include "libc_names.h"
#include "../../libc/include/lrexos.h"
#include "../../libc/include/stdio.h"
#include "../../libc/include/stdlib.h"
#include "../../libc/include/string.h"
#include "libc_names_end.h"

#include <lrexos/errtext.h>

#include "../../kernel/kernel.h"

/* ---- lrx_syscall の差し替え ---- */

#define MAX_CALLS 16

static lrx_sysargs_t calls[MAX_CALLS];
static int           call_count;
static int           replies[MAX_CALLS]; /* 順に返す結果。足りなければ、長さ（a2）を返す */
static int           reply_count;
static jmp_buf       exit_jump;
static int           exit_armed;

static void reset(void)
{
    call_count  = 0;
    reply_count = 0;
    exit_armed  = 0;
    memset(calls, 0, sizeof calls);
}

/* 次からの結果を決める（並べた順に返す） */
static void reply(int value)
{
    if (reply_count < MAX_CALLS) {
        replies[reply_count++] = value;
    }
}

int lrx_syscall(const lrx_sysargs_t *args)
{
    int index = call_count;
    if (call_count < MAX_CALLS) {
        calls[call_count] = *args;
    }
    call_count++;
    if (args->number == LRX_SYS_EXIT && exit_armed) {
        longjmp(exit_jump, 1);
    }
    if (index < reply_count) {
        return replies[index];
    }
    return (int)args->a2;
}

/* ポインタの下位 16 ビット（ブロックに入る値） */
static uint16_t low16(const void *pointer)
{
    return (uint16_t)(uintptr_t)pointer;
}

static int block_is(int index, int number, unsigned a0, unsigned a1, unsigned a2)
{
    const lrx_sysargs_t *b = &calls[index];
    return b->number == number && b->a0 == a0 && b->a1 == a1 && b->a2 == a2;
}

/* ---- システムコールの包み（7.2。SC-10）---- */

TEST(wrappers_build_the_block_and_return_the_result_as_is)
{
    static char         buf[8];
    static lrx_stat_t   st;
    static lrx_dirent_t ent;
    static lrx_utsname_t name;
    const char         *path = "/home/a";

    reset();
    reply(3);
    reply(-ENOENT);
    reply(0);
    reply(-EBADF);
    reply(5);
    reply(-EFAULT);
    reply(0);
    reply(-EEXIST);
    reply(4);
    reply(1);
    reply(-EBADF);
    reply(0);
    CHECK_INT(libc_open(path, O_READ | O_CREATE), 3);
    CHECK_INT(libc_close(7), -ENOENT);
    CHECK_INT(libc_read(3, buf, 40000u), 0);
    CHECK_INT(libc_write(1, buf, 0), -EBADF);
    CHECK_INT(libc_stat(path, &st), 5);
    CHECK_INT(libc_unlink(path), -EFAULT);
    CHECK_INT(libc_mkdir(path), 0);
    CHECK_INT(libc_opendir(path), -EEXIST);
    CHECK_INT(libc_readdir(4, &ent), 4);
    CHECK_INT(libc_closedir(4), 1);
    CHECK_INT(libc_uname(&name), -EBADF);
    CHECK_INT(libc_write(2, buf, 8), 0);
    CHECK_INT(call_count, 12);
    CHECK(block_is(0, LRX_SYS_OPEN, low16(path), O_READ | O_CREATE, 0));
    CHECK(block_is(1, LRX_SYS_CLOSE, 7, 0, 0));
    CHECK(block_is(2, LRX_SYS_READ, 3, low16(buf), 40000u));
    CHECK(block_is(3, LRX_SYS_WRITE, 1, low16(buf), 0));
    CHECK(block_is(4, LRX_SYS_STAT, low16(path), low16(&st), 0));
    CHECK(block_is(5, LRX_SYS_UNLINK, low16(path), 0, 0));
    CHECK(block_is(6, LRX_SYS_MKDIR, low16(path), 0, 0));
    CHECK(block_is(7, LRX_SYS_OPENDIR, low16(path), 0, 0));
    CHECK(block_is(8, LRX_SYS_READDIR, 4, low16(&ent), 0));
    CHECK(block_is(9, LRX_SYS_CLOSEDIR, 4, 0, 0));
    CHECK(block_is(10, LRX_SYS_UNAME, low16(&name), 0, 0));
    CHECK(block_is(11, LRX_SYS_WRITE, 2, low16(buf), 8));
}

TEST(wrappers_pass_negative_and_large_values_as_16_bits)
{
    reset();
    CHECK_INT(libc_close(-1), 0);
    CHECK_INT(libc_open("x", 0x1FF), 0);
    CHECK(block_is(0, LRX_SYS_CLOSE, 0xFFFF, 0, 0));
    CHECK_INT(calls[1].a1, 0x1FF);
}

TEST(exit_passes_the_status)
{
    reset();
    exit_armed = 1;
    if (setjmp(exit_jump) == 0) {
        libc_exit(300);
        CHECK(0); /* ここには来ない */
    }
    CHECK_INT(call_count, 1);
    CHECK(block_is(0, LRX_SYS_EXIT, 300, 0, 0));
    reset();
    exit_armed = 1;
    if (setjmp(exit_jump) == 0) {
        libc_exit(-1);
    }
    CHECK(block_is(0, LRX_SYS_EXIT, 0xFFFF, 0, 0));
}

/* ---- lrx_write_all（SC-21）---- */

TEST(write_all_with_length_0_does_not_call_write)
{
    reset();
    CHECK_INT(lrx_write_all(1, "abc", 0), 0);
    CHECK_INT(call_count, 0);
}

TEST(write_all_writes_the_rest_after_short_writes)
{
    static const char text[] = "abcdefgh";
    reset();
    reply(3);
    reply(4);
    reply(1);
    CHECK_INT(lrx_write_all(5, text, 8), 0);
    CHECK_INT(call_count, 3);
    CHECK(block_is(0, LRX_SYS_WRITE, 5, low16(text), 8));
    CHECK(block_is(1, LRX_SYS_WRITE, 5, low16(text + 3), 5));
    CHECK(block_is(2, LRX_SYS_WRITE, 5, low16(text + 7), 1));
}

TEST(write_all_returns_the_error_of_write_as_is)
{
    static const char text[] = "abcdefgh";
    reset();
    reply(2);
    reply(-ENOSPC);
    reply(6);
    CHECK_INT(lrx_write_all(1, text, 8), -ENOSPC);
    CHECK_INT(call_count, 2);
    CHECK(block_is(1, LRX_SYS_WRITE, 1, low16(text + 2), 6));
    reset();
    reply(-EINVAL);
    CHECK_INT(lrx_write_all(1, text, 1), -EINVAL);
    CHECK_INT(call_count, 1);
}

TEST(write_all_passes_at_most_32767_bytes_to_one_write)
{
    static char big[40000];
    reset();
    CHECK_INT(lrx_write_all(1, big, 32767), 0);
    CHECK_INT(call_count, 1);
    CHECK(block_is(0, LRX_SYS_WRITE, 1, low16(big), 32767));
    reset();
    CHECK_INT(lrx_write_all(1, big, 32768), 0);
    CHECK_INT(call_count, 2);
    CHECK(block_is(0, LRX_SYS_WRITE, 1, low16(big), 32767));
    CHECK(block_is(1, LRX_SYS_WRITE, 1, low16(big + 32767), 1));
    reset();
    reply(32767);
    reply(100);
    CHECK_INT(lrx_write_all(1, big, 40000), 0);
    CHECK_INT(call_count, 3);
    CHECK(block_is(1, LRX_SYS_WRITE, 1, low16(big + 32767), 7233));
    CHECK(block_is(2, LRX_SYS_WRITE, 1, low16(big + 32867), 7133));
}

/* ---- エラーの文（5 章。SC-15。AD-08）---- */

TEST(strerror_has_the_text_of_every_error)
{
#define CHECK_TEXT(name, text)                                \
    CHECK(strcmp(lrx_strerror(-(name)), text) == 0);          \
    CHECK(strcmp(lrx_strerror(name), text) == 0);
    LREXOS_ERRTEXT_LIST(CHECK_TEXT)
#undef CHECK_TEXT
    CHECK(strcmp(lrx_strerror(0), LREXOS_ERRTEXT_UNKNOWN) == 0);
    CHECK(strcmp(lrx_strerror(1), "Unknown error") == 0);
    CHECK(strcmp(lrx_strerror(-1), "Unknown error") == 0);
    CHECK(strcmp(lrx_strerror(-32768), "Unknown error") == 0);
    CHECK(strcmp(lrx_strerror(32767), "Unknown error") == 0);
    CHECK(strcmp(lrx_strerror(2 + 256), "Unknown error") == 0); /* 下位 8 ビットだけで比べない */
}

TEST(strerror_is_the_same_as_the_kernel)
{
    int error;
    for (error = -300; error <= 300; error++) {
        CHECK(strcmp(lrx_strerror(error), k_strerror((int16_t)error)) == 0);
    }
}

/* ---- lrx_perror（7.2）---- */

TEST(perror_writes_four_parts_to_fd_2)
{
    const char *name = "cmd";
    const char *text = lrx_strerror(-ENOENT);
    reset();
    lrx_perror(name, -ENOENT);
    CHECK_INT(call_count, 4);
    CHECK(block_is(0, LRX_SYS_WRITE, 2, low16(name), 3));
    CHECK_INT(calls[1].a0, 2);
    CHECK_INT(calls[1].a2, 2); /* ": " */
    CHECK(block_is(2, LRX_SYS_WRITE, 2, low16(text), (unsigned)strlen(text)));
    CHECK_INT(calls[3].a0, 2);
    CHECK_INT(calls[3].a2, 1); /* 改行 */
}

TEST(perror_stops_at_the_first_failed_part)
{
    int failing;
    for (failing = 0; failing < 4; failing++) {
        reset();
        reply(3); /* "cmd" */
        reply(2); /* ": " */
        reply((int)strlen(lrx_strerror(-EIO)));
        reply(1); /* 改行 */
        replies[failing] = -EIO;
        lrx_perror("cmd", -EIO);
        CHECK_INT(call_count, failing + 1);
    }
    /* 名前が空なら、名前の write は呼ばない（lrx_write_all の長さ 0）。残りの 3 つを書く */
    reset();
    lrx_perror("", -EIO);
    CHECK_INT(call_count, 3);
}

/* ---- <stdio.h>（7.3）---- */

TEST(putchar_writes_one_byte_and_returns_it)
{
    reset();
    CHECK_INT(libc_putchar(0x141), 0x41);
    CHECK_INT(call_count, 1);
    CHECK_INT(calls[0].number, LRX_SYS_WRITE);
    CHECK_INT(calls[0].a0, 1);
    CHECK_INT(calls[0].a2, 1);
    CHECK_INT(libc_putchar(0xFF), 0xFF);
    CHECK_INT(libc_putchar(-1), 0xFF);
    reset();
    reply(0);
    reply(-EIO);
    CHECK_INT(libc_putchar('a'), EOF);
    CHECK_INT(libc_putchar('a'), EOF);
}

TEST(puts_writes_the_text_and_a_newline)
{
    const char *text = "abc";
    reset();
    CHECK_INT(libc_puts(text), 0);
    CHECK_INT(call_count, 2);
    CHECK(block_is(0, LRX_SYS_WRITE, 1, low16(text), 3));
    CHECK_INT(calls[1].a0, 1);
    CHECK_INT(calls[1].a2, 1);
    reset();
    CHECK_INT(libc_puts(""), 0);
    CHECK_INT(call_count, 2);
    CHECK_INT(calls[0].a2, 0);
}

TEST(puts_fails_on_a_short_write_or_an_error)
{
    reset();
    reply(2);
    CHECK_INT(libc_puts("abc"), EOF);
    CHECK_INT(call_count, 1); /* 残りも改行も書かない */
    reset();
    reply(-ENOSPC);
    CHECK_INT(libc_puts("abc"), EOF);
    CHECK_INT(call_count, 1);
    reset();
    reply(3);
    reply(0);
    CHECK_INT(libc_puts("abc"), EOF);
    reset();
    reply(3);
    reply(-EIO);
    CHECK_INT(libc_puts("abc"), EOF);
    CHECK_INT(call_count, 2);
}

/* ---- <string.h>（7.3。標準の C と同じ）---- */

TEST(strlen_counts_to_the_nul)
{
    CHECK_INT(libc_strlen(""), 0);
    CHECK_INT(libc_strlen("a"), 1);
    CHECK_INT(libc_strlen("abc\0def"), 3);
    CHECK_INT(libc_strlen("\xFF\x80"), 2);
}

TEST(strlen_counts_past_32767)
{
    /* Z80 の ptrdiff_t（16 ビット）を超える長さも、size_t で数える（7.4。Codex のレビュー L3-m01）。
       ホストの ptrdiff_t は広いので、ポインタの差でも通る。ここでは数え方の結果だけを確かめる */
    static char long_text[40001];
    memset(long_text, 'x', 40000);
    long_text[40000] = '\0';
    CHECK_INT((long)libc_strlen(long_text), 40000);
    long_text[32767] = '\0';
    CHECK_INT((long)libc_strlen(long_text), 32767);
    long_text[32767] = 'x';
    long_text[32768] = '\0';
    CHECK_INT((long)libc_strlen(long_text), 32768);
}

TEST(strcmp_compares_bytes_as_unsigned)
{
    CHECK_INT(libc_strcmp("", ""), 0);
    CHECK_INT(libc_strcmp("abc", "abc"), 0);
    CHECK(libc_strcmp("abc", "abd") < 0);
    CHECK(libc_strcmp("abd", "abc") > 0);
    CHECK(libc_strcmp("ab", "abc") < 0);
    CHECK(libc_strcmp("abc", "ab") > 0);
    CHECK(libc_strcmp("\x80", "\x7F") > 0);
    CHECK(libc_strcmp("a", "\xFF") < 0);
    CHECK_INT(libc_strcmp("a\xFF", "a\x01"), 0xFF - 0x01);
}

TEST(strncmp_stops_after_n_bytes)
{
    CHECK_INT(libc_strncmp("abc", "abd", 0), 0);
    CHECK_INT(libc_strncmp("abc", "abd", 2), 0);
    CHECK(libc_strncmp("abc", "abd", 3) < 0);
    CHECK_INT(libc_strncmp("abc", "abc", 10), 0);
    CHECK(libc_strncmp("ab", "abc", 3) < 0);
    CHECK(libc_strncmp("abc", "ab", 3) > 0);
    CHECK(libc_strncmp("\x80", "\x7F", 1) > 0);
    CHECK_INT(libc_strncmp("a\0x", "a\0y", 3), 0); /* NUL の後は比べない */
}

TEST(strcpy_copies_the_nul_and_returns_dst)
{
    char buf[8];
    memset(buf, 'z', sizeof buf);
    CHECK(libc_strcpy(buf, "abc") == buf);
    CHECK_BYTES(buf, 5, "abc\0z");
    CHECK(libc_strcpy(buf, "") == buf);
    CHECK_BYTES(buf, 2, "\0b");
}

TEST(strchr_finds_the_first_byte_or_the_nul)
{
    const char *text = "abcabc";
    CHECK(libc_strchr(text, 'b') == text + 1);
    CHECK(libc_strchr(text, 'a') == text);
    CHECK(libc_strchr(text, 'x') == NULL);
    CHECK(libc_strchr(text, '\0') == text + 6);
    CHECK(libc_strchr(text, 0x163) == text + 2); /* char にした値（'c'）を探す */
    CHECK(libc_strchr("a\xFF", 0xFF) != NULL);
    CHECK(libc_strchr("", 'a') == NULL);
}

TEST(memcpy_copies_n_bytes_and_returns_dst)
{
    unsigned char buf[6] = {1, 2, 3, 4, 5, 6};
    CHECK(libc_memcpy(buf, "xyz", 2) == buf);
    CHECK_BYTES(buf, 6, "xy\x03\x04\x05\x06");
    CHECK(libc_memcpy(buf, "q", 0) == buf);
    CHECK_BYTES(buf, 1, "x");
    CHECK(libc_memcpy(buf + 1, "a\0b", 3) == buf + 1);
    CHECK_BYTES(buf, 5, "xa\0b\x05");
}

TEST(memset_fills_with_the_byte_and_returns_s)
{
    unsigned char buf[6] = {1, 2, 3, 4, 5, 6};
    CHECK(libc_memset(buf + 1, 0x1AB, 3) == buf + 1);
    CHECK_BYTES(buf, 6, "\x01\xAB\xAB\xAB\x05\x06");
    CHECK(libc_memset(buf, 0, 0) == buf);
    CHECK_BYTES(buf, 1, "\x01");
    libc_memset(buf, -1, 1);
    CHECK_BYTES(buf, 2, "\xFF\xAB");
}

TEST(memcmp_compares_bytes_as_unsigned)
{
    CHECK_INT(libc_memcmp("abc", "abd", 0), 0);
    CHECK_INT(libc_memcmp("abc", "abd", 2), 0);
    CHECK(libc_memcmp("abc", "abd", 3) < 0);
    CHECK(libc_memcmp("abd", "abc", 3) > 0);
    CHECK_INT(libc_memcmp("a\0b", "a\0b", 3), 0); /* NUL で止まらない */
    CHECK(libc_memcmp("a\0c", "a\0b", 3) > 0);
    CHECK(libc_memcmp("\x80", "\x7F", 1) > 0);
    CHECK_INT(libc_memcmp("\xFF", "\x01", 1), 0xFE);
}

/* ---- 数の関数（7.2。SC-23）---- */

/* lrx_format_dec の文字と戻り値が expected で、buf の NUL より後ろを変えていない */
static int format_dec_is(unsigned long value, const char *expected)
{
    char   buf[14];
    size_t size = strlen(expected);
    int    length;
    memset(buf, 'z', sizeof buf);
    length = lrx_format_dec(buf, value);
    return length == (int)size && memcmp(buf, expected, size + 1) == 0 && buf[size + 1] == 'z' && buf[13] == 'z';
}

TEST(format_dec_writes_the_digits_without_leading_zeros)
{
    CHECK(format_dec_is(0, "0"));
    CHECK(format_dec_is(9, "9"));
    CHECK(format_dec_is(10, "10"));
    CHECK(format_dec_is(100, "100"));
    CHECK(format_dec_is(65535UL, "65535"));
    CHECK(format_dec_is(65536UL, "65536"));
    CHECK(format_dec_is(1000000UL, "1000000"));
    CHECK(format_dec_is(9999999UL, "9999999"));
    CHECK(format_dec_is(10000000UL, "10000000"));
    CHECK(format_dec_is(999999999UL, "999999999"));
    CHECK(format_dec_is(1000000000UL, "1000000000"));
    CHECK(format_dec_is(1048656UL, "1048656"));
    CHECK(format_dec_is(4000000000UL, "4000000000"));
    CHECK(format_dec_is(4294967295UL, "4294967295"));
}

/* lrx_format_hex の文字が expected で、buf の NUL より後ろを変えていない */
static int format_hex_is(unsigned long value, int digits, const char *expected)
{
    char   buf[11];
    size_t size = strlen(expected);
    memset(buf, 'z', sizeof buf);
    lrx_format_hex(buf, value, digits);
    return memcmp(buf, expected, size + 1) == 0 && buf[size + 1] == 'z' && buf[10] == 'z';
}

TEST(format_hex_writes_the_low_digits_in_upper_case_with_zeros)
{
    CHECK(format_hex_is(0xABUL, 1, "B"));
    CHECK(format_hex_is(0x0UL, 1, "0"));
    CHECK(format_hex_is(0x0FUL, 2, "0F"));
    CHECK(format_hex_is(0xABUL, 2, "AB"));
    CHECK(format_hex_is(0x7EUL, 2, "7E"));
    CHECK(format_hex_is(0x12345UL, 4, "2345"));
    CHECK(format_hex_is(0x0UL, 8, "00000000"));
    CHECK(format_hex_is(0x1FUL, 8, "0000001F"));
    CHECK(format_hex_is(0x12345678UL, 8, "12345678"));
    CHECK(format_hex_is(0xABCDEF09UL, 8, "ABCDEF09"));
    CHECK(format_hex_is(0xFFFFFFFFUL, 8, "FFFFFFFF"));
    CHECK(format_hex_is(0x9ABUL, 3, "9AB"));
}

TEST(format_hex_writes_an_empty_text_out_of_range)
{
    CHECK(format_hex_is(0x12UL, 0, ""));
    CHECK(format_hex_is(0x12UL, 9, ""));
    CHECK(format_hex_is(0x12UL, -1, ""));
    CHECK(format_hex_is(0x12UL, 256, ""));
}

/* lrx_parse_dec の結果。成功なら値、失敗なら戻り値を返す。失敗で *value が変わらないことも確かめる */
static long parse(const char *s, unsigned int max)
{
    unsigned int value  = 54321u;
    int          result = lrx_parse_dec(s, max, &value);
    if (result != 0) {
        CHECK_INT(value, 54321u);
        return result;
    }
    return (long)value;
}

TEST(parse_dec_reads_digits_up_to_max)
{
    CHECK_INT(parse("0", 0), 0);
    CHECK_INT(parse("00", 0), 0);
    CHECK_INT(parse("1", 0), -EINVAL);
    CHECK_INT(parse("10", 32767u), 10);
    CHECK_INT(parse("007", 32767u), 7);
    CHECK_INT(parse("9", 9), 9); /* 0〜9 のどの数字も読む */
    CHECK_INT(parse("12340", 65535u), 12340);
    CHECK_INT(parse("56789", 65535u), 56789);
    CHECK_INT(parse("32767", 32767u), 32767);
    CHECK_INT(parse("032767", 32767u), 32767);
    CHECK_INT(parse("32768", 32767u), -EINVAL);
    CHECK_INT(parse("65535", 65535u), 65535);
    CHECK_INT(parse("65536", 65535u), -EINVAL);
    CHECK_INT(parse("65537", 65535u), -EINVAL);
    CHECK_INT(parse("0000000000000000000000000001", 1), 1);
}

TEST(parse_dec_rejects_other_text_without_changing_the_value)
{
    CHECK_INT(parse("", 65535u), -EINVAL);
    CHECK_INT(parse("-1", 65535u), -EINVAL);
    CHECK_INT(parse("+1", 65535u), -EINVAL);
    CHECK_INT(parse(" 1", 65535u), -EINVAL);
    CHECK_INT(parse("1 ", 65535u), -EINVAL);
    CHECK_INT(parse("1x", 65535u), -EINVAL);
    CHECK_INT(parse("/", 65535u), -EINVAL);
    CHECK_INT(parse(":", 65535u), -EINVAL);
    CHECK_INT(parse("1\xB1", 65535u), -EINVAL);
    /* あふれて小さな値にならない（16 ビットで 0・1、32 ビットで 0・1 になる値と、とても長い並び） */
    CHECK_INT(parse("4294967296", 65535u), -EINVAL);
    CHECK_INT(parse("4294967297", 65535u), -EINVAL);
    CHECK_INT(parse("99999999999999999999999999999999", 65535u), -EINVAL);
    CHECK_INT(parse("10000000000000000000000000000000", 65535u), -EINVAL);
}

int main(void)
{
    RUN(wrappers_build_the_block_and_return_the_result_as_is);
    RUN(wrappers_pass_negative_and_large_values_as_16_bits);
    RUN(exit_passes_the_status);
    RUN(write_all_with_length_0_does_not_call_write);
    RUN(write_all_writes_the_rest_after_short_writes);
    RUN(write_all_returns_the_error_of_write_as_is);
    RUN(write_all_passes_at_most_32767_bytes_to_one_write);
    RUN(strerror_has_the_text_of_every_error);
    RUN(strerror_is_the_same_as_the_kernel);
    RUN(perror_writes_four_parts_to_fd_2);
    RUN(perror_stops_at_the_first_failed_part);
    RUN(putchar_writes_one_byte_and_returns_it);
    RUN(puts_writes_the_text_and_a_newline);
    RUN(puts_fails_on_a_short_write_or_an_error);
    RUN(strlen_counts_to_the_nul);
    RUN(strlen_counts_past_32767);
    RUN(strcmp_compares_bytes_as_unsigned);
    RUN(strncmp_stops_after_n_bytes);
    RUN(strcpy_copies_the_nul_and_returns_dst);
    RUN(strchr_finds_the_first_byte_or_the_nul);
    RUN(memcpy_copies_n_bytes_and_returns_dst);
    RUN(memset_fills_with_the_byte_and_returns_s);
    RUN(memcmp_compares_bytes_as_unsigned);
    RUN(format_dec_writes_the_digits_without_leading_zeros);
    RUN(format_hex_writes_the_low_digits_in_upper_case_with_zeros);
    RUN(format_hex_writes_an_empty_text_out_of_range);
    RUN(parse_dec_reads_digits_up_to_max);
    RUN(parse_dec_rejects_other_text_without_changing_the_value);
    return test_finish("test_libc");
}
