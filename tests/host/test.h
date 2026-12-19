/* SPDX-License-Identifier: MIT */
/*
 * ホストの C のテストの、小さな道具（外部の部品を使わない）。
 *
 * テストは「TEST(名前) { ... }」の形の関数で書き、main から RUN(名前) で呼ぶ。
 * CHECK が外れると、場所を表示して数え、最後に test_finish() が失敗の数で終了コードを決める。
 */
#ifndef LREXOS_HOST_TEST_H
#define LREXOS_HOST_TEST_H

#include <stdio.h>
#include <string.h>

static int test_checks;
static int test_failures;
static const char *test_current = "";

#define TEST(name) static void test_##name(void)
#define RUN(name)                \
    do {                         \
        test_current = #name;    \
        test_##name();           \
    } while (0)

#define CHECK(condition)                                                                        \
    do {                                                                                        \
        test_checks++;                                                                          \
        if (!(condition)) {                                                                     \
            test_failures++;                                                                    \
            printf("FAIL %s (%s:%d): %s\n", test_current, __FILE__, __LINE__, #condition);       \
        }                                                                                       \
    } while (0)

#define CHECK_INT(actual, expected)                                                             \
    do {                                                                                        \
        long test_actual = (long)(actual);                                                      \
        long test_expected = (long)(expected);                                                  \
        test_checks++;                                                                          \
        if (test_actual != test_expected) {                                                     \
            test_failures++;                                                                    \
            printf("FAIL %s (%s:%d): %s = %ld, expected %ld\n", test_current, __FILE__, __LINE__, \
                   #actual, test_actual, test_expected);                                        \
        }                                                                                       \
    } while (0)

/* 長さ length のバイトの並びを比べる（途中に NUL があってもよい）。 */
#define CHECK_BYTES(actual, actual_length, expected)                                            \
    do {                                                                                        \
        size_t test_length = sizeof(expected) - 1;                                              \
        test_checks++;                                                                          \
        if ((size_t)(actual_length) != test_length || memcmp((actual), (expected), test_length) != 0) { \
            test_failures++;                                                                    \
            printf("FAIL %s (%s:%d): %s is \"", test_current, __FILE__, __LINE__, #actual);      \
            test_print_bytes((const unsigned char *)(actual), (size_t)(actual_length));         \
            printf("\", expected \"");                                                          \
            test_print_bytes((const unsigned char *)(expected), test_length);                   \
            printf("\"\n");                                                                     \
        }                                                                                       \
    } while (0)

static void test_print_bytes(const unsigned char *bytes, size_t length)
{
    size_t index;
    for (index = 0; index < length; index++) {
        unsigned char c = bytes[index];
        if (c >= 0x20 && c < 0x7F && c != '"' && c != '\\') {
            putchar(c);
        } else {
            printf("\\x%02X", c);
        }
    }
}

static int test_finish(const char *suite)
{
    (void)test_print_bytes; /* CHECK_BYTES を使わないテストで、「使われない関数」の警告を出さない */
    printf("%s: %d checks, %d failures\n", suite, test_checks, test_failures);
    return test_failures == 0 ? 0 : 1;
}

#endif
