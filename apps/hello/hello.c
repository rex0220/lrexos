/* SPDX-License-Identifier: MIT */
/*
 * hello: あいさつの文と、渡された引数を 1 行ずつ出す（要件 8.2。docs/syscall.md の 8 章、SC-21、SC-31）。
 *
 *   lrex:/$ hello a "b c"
 *   Hello from a C application!
 *   a
 *   b c
 *
 * C で書くアプリのひな形を兼ねる。
 * - 入口は main(int argc, char **argv)。argv[0] は打った名前で、argv[argc] は NULL（docs/abi-z80.md の 4.1）。
 * - 出力は lrx_write_all で書き、失敗したら lrx_perror で "<コマンドの名前>: <文>" を出して、0 以外で終わる。
 * - main の return の値が、終了コードになる（exit を呼ばなくてよい）。
 * - ビルドは make apps（build/bin/hello.lrx）。
 */
#include <lrexos.h>
#include <stdlib.h>
#include <string.h>

#define STDOUT_FD 1

static const char greeting[] = "Hello from a C application!";

/* text と改行を標準出力に書く。0 か、負のエラー番号を返す */
static int put_line(const char *text)
{
    int result = lrx_write_all(STDOUT_FD, text, strlen(text));
    if (result == 0) {
        result = lrx_write_all(STDOUT_FD, "\n", 1);
    }
    return result;
}

int main(int argc, char **argv)
{
    int result = put_line(greeting);
    int index;
    for (index = 1; result == 0 && index < argc; index++) {
        result = put_line(argv[index]);
    }
    if (result < 0) {
        lrx_perror("hello", result);
        return EXIT_FAILURE;
    }
    return EXIT_SUCCESS;
}
