/* SPDX-License-Identifier: MIT */
/*
 * head: 先頭の行を出す（要件 8.2。docs/syscall.md の 8 章「入力の読み方」、SC-21、SC-23、SC-24、SC-27、SC-31）。
 *
 *   lrex:/home$ head -n 1 readme.txt
 *   Welcome to LrexOS.
 *
 * - 行数は「-n 数」（最初の引数のときだけ。0〜32767）で決め、無ければ 10。ファイルは 1 つまで。無ければ
 *   標準入力を読む（閉じない）。引数の誤りは EINVAL（SC-24）。
 * - 行を貯めず、読んだバイトを写しながら LF を数え、行数に届いたら、残りを読まない（LF で終わらない最後の行は、
 *   そのまま出す）。行数が 0 なら read を呼ばない（ファイルは開いて閉じる）。
 * - 写す → 自分で開いた入力を閉じる → FD 1 を閉じる、の順に進み、どこで失敗しても、その文を出して 1 で終わる
 *   （FD 1 の close は、/dev/led の、LF で終わらない最後の行の誤りを返す。4.3）。
 */
#include <lrexos.h>
#include <stdlib.h>
#include <string.h>

#define STDIN_FD  0
#define STDOUT_FD 1
#define LINES_MAX 32767u /* -n の最大（SC-27） */

static char buffer[512]; /* 1 回の read に求める大きさ（cat と同じ） */

/* fd から、lines 行（1 以上）を標準出力へ写す。0 か、負のエラー番号を返す */
static int copy(int fd, unsigned int lines)
{
    int size;
    while ((size = read(fd, buffer, sizeof buffer)) > 0) {
        const char *next = buffer;
        const char *end  = buffer + size;
        int         result;
        do {
            if (*next++ == '\n' && --lines == 0) {
                break;
            }
        } while (next != end);
        if ((result = lrx_write_all(STDOUT_FD, buffer, (size_t)(next - buffer))) < 0) {
            return result;
        }
        if (lines == 0) {
            return 0;
        }
    }
    return size;
}

int main(int argc, char **argv)
{
    unsigned int lines  = 10;
    int          first  = 1; /* ファイルの引数の位置 */
    int          fd     = STDIN_FD;
    int          result = 0;
    if (argc > 1 && strcmp(argv[1], "-n") == 0) {
        result = argc > 2 ? lrx_parse_dec(argv[2], LINES_MAX, &lines) : -EINVAL;
        first  = 3;
    }
    if (result == 0 && argc > first + 1) {
        result = -EINVAL;
    }
    if (result == 0 && argc > first) {
        result = fd = open(argv[first], O_READ);
    }
    if (result >= 0 && lines > 0) {
        result = copy(fd, lines);
    }
    if (result >= 0 && argc > first) {
        result = close(fd);
    }
    if (result >= 0) {
        result = close(STDOUT_FD);
    }
    if (result < 0) {
        lrx_perror("head", result);
        return EXIT_FAILURE;
    }
    return EXIT_SUCCESS;
}
