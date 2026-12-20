/* SPDX-License-Identifier: MIT */
/*
 * cp: 通常のファイルを、先のパスへ写す（先を作るか空にして書く）（要件 8.2。docs/syscall.md の 8 章「cat・cp の
 * 写し方」「cp のエラー」、SC-19、SC-21、SC-24、SC-31）。
 *
 *   lrex:/home$ cp readme.txt copy.txt
 *
 * - 引数は、元と先の 2 つ（ほかの数は EINVAL。SC-24）。
 * - 元を stat し、通常のファイルでなければエラー（ディレクトリは EISDIR、デバイスは EINVAL）。先を stat し、
 *   ディレクトリならエラー（EISDIR）。先が無い（ENOENT）のは、エラーにしない。
 * - 元を開いたまま、先を書くために開く。元と先が同じファイルなら、ここで EBUSY になる（SC-19。ファイルは変わらない）。
 * - 写し終えたら、先、元の順に閉じる。どのエラーでも、最初のエラーの文を出して 1 で終わる（開いている FD は OS が
 *   閉じる）。/dev/led の、LF で終わらない最後の行の誤りは、先の close が返す（4.3）。
 */
#include <lrexos.h>
#include <stdlib.h>

/* 1 回の read に求める大きさ（cat と同じ。docs/syscall.md の 8 章） */
static char buffer[512];

/* from を to へ写す。0 か、負のエラー番号を返す */
static int copy(const char *from, const char *to)
{
    lrx_stat_t st;
    int        in;
    int        out;
    int        length;
    int        result;

    if ((result = stat(from, &st)) < 0) {
        return result;
    }
    if (st.type != LRX_TYPE_FILE) {
        return st.type == LRX_TYPE_DIR ? -EISDIR : -EINVAL;
    }
    result = stat(to, &st);
    if (result == 0 && st.type == LRX_TYPE_DIR) {
        return -EISDIR;
    }
    if (result < 0 && result != -ENOENT) {
        return result;
    }
    if ((in = open(from, O_READ)) < 0) {
        return in;
    }
    if ((out = open(to, O_WRITE | O_CREATE | O_TRUNC)) < 0) {
        return out; /* 元と先が同じファイルなら EBUSY */
    }
    while ((length = read(in, buffer, sizeof buffer)) > 0) {
        if ((result = lrx_write_all(out, buffer, (size_t)length)) < 0) {
            return result;
        }
    }
    if (length < 0) {
        return length;
    }
    if ((result = close(out)) < 0) {
        return result; /* 元は閉じずに終わる */
    }
    return close(in);
}

int main(int argc, char **argv)
{
    int result = argc == 3 ? copy(argv[1], argv[2]) : -EINVAL;
    if (result < 0) {
        lrx_perror("cp", result);
        return EXIT_FAILURE;
    }
    return EXIT_SUCCESS;
}
