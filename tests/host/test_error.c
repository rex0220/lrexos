/* SPDX-License-Identifier: MIT */
/*
 * エラーの文のテスト（kernel/error.c、include/lrexos/errtext.h）。
 * docs/syscall.md の 5 章（SC-15）。要件 ERR-01、ERR-03、ERR-04。
 *
 * 期待する値と文は、errtext.h を使わずに、docs/syscall.md の 5 章の表から書き写してある
 * （表と実装が、別々に同じであることを確かめるため）。
 */
#include <lrexos/errno.h>
#include <lrexos/errtext.h>

#include "../../kernel/kernel.h"
#include "test.h"

typedef struct {
    int         number;
    const char *text;
} expected_t;

static const expected_t expected[] = {
    {2, "No such file or directory"},
    {4, "Interrupted"},
    {5, "I/O error"},
    {8, "Exec format error"},
    {9, "Bad file descriptor"},
    {12, "Out of memory"},
    {14, "Bad address"},
    {16, "Resource busy"},
    {17, "File exists"},
    {20, "Not a directory"},
    {21, "Is a directory"},
    {22, "Invalid argument"},
    {24, "Too many open files"},
    {28, "No space left on device"},
    {36, "File name too long"},
    {38, "Function not implemented"},
    {39, "Directory not empty"},
};

#define EXPECTED_COUNT (sizeof expected / sizeof expected[0])

static const expected_t *find(int number)
{
    size_t index;
    for (index = 0; index < EXPECTED_COUNT; index++) {
        if (expected[index].number == number) {
            return &expected[index];
        }
    }
    return 0;
}

TEST(names_have_the_documented_values)
{
    CHECK_INT(ENOENT, 2);
    CHECK_INT(EINTR, 4);
    CHECK_INT(EIO, 5);
    CHECK_INT(ENOEXEC, 8);
    CHECK_INT(EBADF, 9);
    CHECK_INT(ENOMEM, 12);
    CHECK_INT(EFAULT, 14);
    CHECK_INT(EBUSY, 16);
    CHECK_INT(EEXIST, 17);
    CHECK_INT(ENOTDIR, 20);
    CHECK_INT(EISDIR, 21);
    CHECK_INT(EINVAL, 22);
    CHECK_INT(EMFILE, 24);
    CHECK_INT(ENOSPC, 28);
    CHECK_INT(ENAMETOOLONG, 36);
    CHECK_INT(ENOSYS, 38);
    CHECK_INT(ENOTEMPTY, 39);
}

TEST(all_seventeen_errors_have_their_text)
{
    size_t index;
    CHECK_INT(EXPECTED_COUNT, 17);
    for (index = 0; index < EXPECTED_COUNT; index++) {
        const char *text = k_strerror((int16_t)-expected[index].number);
        CHECK(strcmp(text, expected[index].text) == 0);
        if (strcmp(text, expected[index].text) != 0) {
            printf("  error %d: \"%s\"\n", expected[index].number, text);
        }
    }
}

TEST(positive_numbers_give_the_same_text)
{
    size_t index;
    for (index = 0; index < EXPECTED_COUNT; index++) {
        CHECK(k_strerror((int16_t)expected[index].number) == k_strerror((int16_t)-expected[index].number));
    }
}

TEST(every_other_number_is_unknown)
{
    /* 16 ビットの値をすべて通す（表の 17 個と、その負の値のほかは、どれも Unknown error） */
    long value;
    long unknown = 0;
    long wrong = 0;
    for (value = -32768; value <= 32767; value++) {
        const char       *text = k_strerror((int16_t)value);
        const expected_t *entry = find((int)(value < 0 ? -value : value));
        if (entry == 0) {
            unknown++;
            if (strcmp(text, "Unknown error") != 0) {
                wrong++;
            }
        } else if (strcmp(text, entry->text) != 0) {
            wrong++;
        }
    }
    CHECK_INT(wrong, 0);
    CHECK_INT(unknown, 65536 - 2 * 17);
    CHECK(strcmp(k_strerror(0), "Unknown error") == 0);
    CHECK(strcmp(k_strerror(1), "Unknown error") == 0);
    CHECK(strcmp(k_strerror(-1), "Unknown error") == 0);
    CHECK(strcmp(k_strerror(40), "Unknown error") == 0);
    CHECK(strcmp(k_strerror(258), "Unknown error") == 0); /* 下位 8 ビットが 2（ENOENT）でも、別の番号 */
    CHECK(strcmp(k_strerror(-32768), "Unknown error") == 0);
    CHECK(strcmp(LREXOS_ERRTEXT_UNKNOWN, "Unknown error") == 0);
}

TEST(texts_are_ascii_without_newline)
{
    /* OS の表示は英語（ASCII）。文の終わりに、句点も改行も付けない（要件 ERR-04） */
    size_t index;
    for (index = 0; index < EXPECTED_COUNT; index++) {
        const char *text = k_strerror((int16_t)expected[index].number);
        size_t      length = strlen(text);
        size_t      at;
        CHECK(length > 0 && length < 32);
        for (at = 0; at < length; at++) {
            CHECK(text[at] >= 0x20 && text[at] < 0x7F);
        }
        CHECK(text[length - 1] != '.');
    }
}

int main(void)
{
    RUN(names_have_the_documented_values);
    RUN(all_seventeen_errors_have_their_text);
    RUN(positive_numbers_give_the_same_text);
    RUN(every_other_number_is_unknown);
    RUN(texts_are_ascii_without_newline);
    return test_finish("test_error");
}
