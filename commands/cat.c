/* SPDX-License-Identifier: MIT */
/*
 * cat: ファイルの内容を、引数の順に標準出力へ出す。引数が無ければ、標準入力を終わりまで出す（要件 8.2。
 * docs/syscall.md の 8 章「cat・cp の写し方」、SC-21、SC-31）。
 *
 *   lrex:/$ cat /home/readme.txt
 *   Welcome to LrexOS.
 *   Type "help" to see the commands.
 *   Try the samples: led, guess, memo, primes
 *
 * - 入力は 1 つずつ、開く → 終わりまで写す → 閉じる、の順で処理する（同時に開く入力は 1 つだけ）。
 *   標準入力（FD 0）は閉じない。
 * - 最初のエラー（開けない・読めない・書けない・閉じられない）で、その文を出して 1 で終わる。残りの引数は
 *   処理しない。エラーで終わるときに開いている FD は、OS が閉じる。
 * - 写し終えたら、FD 1 を閉じて、出力の最後のエラーを確かめる（/dev/led の、LF で終わらない最後の行。4.3）。
 */
#include <lrexos.h>
#include <stdlib.h>

#define STDIN_FD  0
#define STDOUT_FD 1

/* 1 回の read に求める大きさ（docs/syscall.md の 8 章） */
static char buffer[512];

/* fd を終わりまで読み、読めた分を標準出力へ書く。0 か、負のエラー番号を返す */
static int copy(int fd)
{
    int length;
    while ((length = read(fd, buffer, sizeof buffer)) > 0) {
        int result = lrx_write_all(STDOUT_FD, buffer, (size_t)length);
        if (result < 0) {
            return result;
        }
    }
    return length;
}

int main(int argc, char **argv)
{
    int result = argc < 2 ? copy(STDIN_FD) : 0;
    int index;
    for (index = 1; result == 0 && index < argc; index++) {
        int fd = open(argv[index], O_READ);
        result = fd < 0 ? fd : copy(fd);
        if (result == 0) {
            result = close(fd);
        }
    }
    if (result == 0) {
        result = close(STDOUT_FD);
    }
    if (result < 0) {
        lrx_perror("cat", result);
        return EXIT_FAILURE;
    }
    return EXIT_SUCCESS;
}
