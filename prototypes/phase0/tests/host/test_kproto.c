/* SPDX-License-Identifier: MIT */
/* 試作 1b: 共通の部分を、ホストの C で試す（cc -std=c99 -Wall -Wextra -Werror -pedantic） */
#include <stdio.h>
#include <string.h>
#include "kproto.h"

static int failures;

#define CHECK(cond)                                                    \
    do {                                                               \
        if (!(cond)) {                                                 \
            printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);     \
            failures++;                                                \
        }                                                              \
    } while (0)

static void expect_path(const char *cwd, const char *path, int expected, const char *out_expected)
{
    char out[PATH_MAX];
    int result = path_resolve(cwd, path, out);
    if (result != expected || (expected == 0 && strcmp(out, out_expected) != 0)) {
        printf("FAIL path_resolve(\"%s\", \"%s\") = %d \"%s\"\n", cwd, path, result, result == 0 ? out : "");
        failures++;
    }
}

static void test_path(void)
{
    char long_name[80];
    char deep[200];
    int index;
    expect_path("/", "home", 0, "/home");
    expect_path("/home", "a/b/../c", 0, "/home/a/c");
    expect_path("/home", "/tmp//x/./y/", 0, "/tmp/x/y");
    expect_path("/home", "../../..", 0, "/");
    expect_path("/", ".", 0, "/");
    expect_path("/a/b", "..", 0, "/a");
    expect_path("/", "", -E_NOENT, "");
    expect_path("/", "a\tb", -E_INVAL, "");
    memset(long_name, 'x', 63);
    long_name[63] = '\0';
    {
        char out[PATH_MAX];
        CHECK(path_resolve("/", long_name, out) == 0 && strlen(out) == 64);
    }
    memset(long_name, 'x', 64);
    long_name[64] = '\0';
    expect_path("/", long_name, -E_NAMETOOLONG, "");
    /* 結果が 127 バイトなら通り、128 バイトなら断る: "a/" × 62 + "ab" → "/a/…/a/ab"（62 × 2 + 3 = 127） */
    for (index = 0; index < 124; index++) {
        deep[index] = (index % 2 == 0) ? 'a' : '/';
    }
    deep[124] = 'a';
    deep[125] = 'b';
    deep[126] = '\0';
    {
        char out[PATH_MAX];
        int result = path_resolve("/", deep, out);
        CHECK(result == 0 && strlen(out) == 127);
        deep[126] = 'c';
        deep[127] = '\0';
        CHECK(path_resolve("/", deep, out) == -E_NAMETOOLONG);
    }
}

static void test_parse(void)
{
    char line[LINE_MAX];
    command_t cmd;

    strcpy(line, "echo  Hello   World");
    CHECK(parse_line(line, &cmd) == 0 && cmd.argc == 3 && strcmp(cmd.argv[2], "World") == 0 && cmd.argv[3] == 0);

    strcpy(line, "echo \"a  b\" 'c d'e > out.txt");
    CHECK(parse_line(line, &cmd) == 0 && cmd.argc == 3 && strcmp(cmd.argv[1], "a  b") == 0 &&
          strcmp(cmd.argv[2], "c de") == 0 && strcmp(cmd.output, "out.txt") == 0 && cmd.append == 0);

    strcpy(line, "echo World >> hello.txt");
    CHECK(parse_line(line, &cmd) == 0 && cmd.argc == 2 && cmd.append == 1 && strcmp(cmd.output, "hello.txt") == 0);

    strcpy(line, "cat < hello.txt");
    CHECK(parse_line(line, &cmd) == 0 && cmd.argc == 1 && strcmp(cmd.input, "hello.txt") == 0 && cmd.output == 0);

    strcpy(line, "echo a>b");
    CHECK(parse_line(line, &cmd) == 0 && cmd.argc == 2 && strcmp(cmd.argv[1], "a") == 0 && strcmp(cmd.output, "b") == 0);

    strcpy(line, "echo \">\"");
    CHECK(parse_line(line, &cmd) == 0 && cmd.argc == 2 && strcmp(cmd.argv[1], ">") == 0 && cmd.output == 0);

    strcpy(line, "echo \"open");
    CHECK(parse_line(line, &cmd) == -E_INVAL);

    strcpy(line, "ls >");
    CHECK(parse_line(line, &cmd) == -E_INVAL);

    strcpy(line, "   ");
    CHECK(parse_line(line, &cmd) == 0 && cmd.argc == 0);
}

static void test_util(void)
{
    char buf[8];
    const char *end;
    CHECK(k_format_u16(0, buf) == 1 && strcmp(buf, "0") == 0);
    CHECK(k_format_u16(65535, buf) == 5 && strcmp(buf, "65535") == 0);
    CHECK(k_format_u16(1000, buf) == 4 && strcmp(buf, "1000") == 0);
    CHECK(k_parse_u16("255\n", &end) == 255 && *end == '\n');
    CHECK(k_parse_u16("65536", &end) == -1);
    CHECK(k_parse_u16("x", &end) == -1);
    CHECK(k_strcmp("abc", "abd") < 0 && k_strcmp("b", "a") > 0 && k_strcmp("a", "a") == 0);
}

int main(void)
{
    test_path();
    test_parse();
    test_util();
    if (failures != 0) {
        printf("%d failure(s)\n", failures);
        return 1;
    }
    printf("host tests: all passed\n");
    return 0;
}
