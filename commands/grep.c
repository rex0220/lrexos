/* SPDX-License-Identifier: MIT */
/*
 * grep: 文字列を含む行を出す（要件 8.2、CMD-03。docs/syscall.md の 8 章「入力の読み方」、SC-21、SC-24、SC-25、
 * SC-31）。
 *
 *   lrex:/home$ grep LrexOS readme.txt
 *   Welcome to LrexOS.
 *
 * - 文字列（最初の引数）を、各行の中のバイトの並びとして探す（大文字と小文字を区別する。空の文字列はどの行にも
 *   一致する）。一致した行を、LF を付けて出す。ファイルが 2 つ以上なら、行の前に「名前:」を付ける。
 * - 1 行は、先頭の 512 バイトだけを調べる。先頭の 512 バイトを読み終えた時か、その前に LF か入力の終わりに
 *   着いた時に一致を決め、一致していれば、行の全体を出す（512 バイトを超える分も）。読んだバイトを 1 つずつ見て
 *   進めるので、read の分け方によらずに、同じ時に決まる。
 * - 入力のエラー（開けない・読めない・閉じられない）は、その文を出して次のファイルへ進む。一致を決める前の行は
 *   捨て、出し始めた行には LF を補う。読めなかったファイルも閉じる（文は、最初のエラーの 1 つだけ）。
 * - 出力のエラーは、その場で文を出して 2 で終わる。終了コードは、エラーがあれば 2、一致した行があれば 0、
 *   無ければ 1。
 */
#include <lrexos.h>
#include <stdlib.h>
#include <string.h>

#define STDIN_FD  0
#define STDOUT_FD 1
#define TROUBLE   2 /* エラーの終了コード（要件 CMD-03） */

/* 1 つの行の状態 */
#define UNDECIDED 0 /* 一致を決める前（line に貯めている） */
#define COPYING   1 /* 一致して、行の残りを写している */
#define SKIPPING  2 /* 一致せず、行の残りを読み捨てている */

/* 1 行の中で調べる大きさ（SC-25） */
#define LINE_SIZE 512

static char          buffer[512];     /* 1 回の read に求める大きさ（cat と同じ） */
static char          line[LINE_SIZE]; /* 行の先頭の 512 バイト（一致を決める前は、LF も置く） */
static size_t        length;          /* line の中の、LF を除いたバイトの数 */
static unsigned char state;
static const char   *pattern;
static size_t        pattern_size;
static const char   *label;  /* 行の前に付ける名前（付けないなら NULL） */
static unsigned char found;  /* 一致した行があった */
static unsigned char broken; /* 出力のエラーが起きた */

/* 標準出力へ書く。0 か、負のエラー番号を返す（エラーなら broken を立てる） */
static int output(const char *data, size_t size)
{
    int result = lrx_write_all(STDOUT_FD, data, size);
    if (result < 0) {
        broken = 1;
    }
    return result;
}

/* line の先頭の length バイトの中に、文字列のバイトの並びがあるか（NUL も比べる） */
static unsigned char matches(void)
{
    size_t start;
    for (start = 0; start + pattern_size <= length; start++) {
        if (memcmp(line + start, pattern, pattern_size) == 0) {
            return 1;
        }
    }
    return 0;
}

/* 一致を決める。一致していれば、名前と、line の先頭の size バイトを書いて、COPYING にする */
static int decide(size_t size)
{
    int result = 0;
    state      = SKIPPING;
    if (matches()) {
        found = 1;
        state = COPYING;
        if (label != NULL) {
            result = output(label, strlen(label));
            if (result == 0) {
                result = output(":", 1);
            }
        }
        if (result == 0) {
            result = output(line, size);
        }
    }
    return result;
}

/* fd を終わりまで読み、一致した行を出す。0 か、負のエラー番号を返す */
static int search(int fd)
{
    int count;
    state  = UNDECIDED;
    length = 0;
    while ((count = read(fd, buffer, sizeof buffer)) > 0) {
        const char *next = buffer;
        const char *end  = buffer + count;
        do {
            int  result = 0;
            char byte   = *next++;
            if (state == UNDECIDED) {
                line[length] = byte;
                if (byte == '\n') {
                    result = decide(length + 1); /* 一致すれば、LF まで書く */
                    state  = UNDECIDED;
                    length = 0;
                } else if (++length == LINE_SIZE) {
                    result = decide(LINE_SIZE);
                }
            } else {
                /* 行の終わり（LF）か、読んだ分の終わりまでを、まとめて写すか読み捨てる */
                const char *start = next - 1;
                while (byte != '\n' && next != end) {
                    byte = *next++;
                }
                if (state == COPYING) {
                    result = output(start, (size_t)(next - start));
                }
                if (byte == '\n') {
                    state  = UNDECIDED;
                    length = 0;
                }
            }
            if (result < 0) {
                return result;
            }
        } while (next != end);
    }
    if (state == COPYING) {
        int result = output("\n", 1); /* 出し始めた行を、LF で終える（入力の終わりと、読めなかった時） */
        if (result < 0) {
            return result;
        }
    } else if (state == UNDECIDED && count == 0 && length > 0) {
        line[length] = '\n'; /* LF で終わらない最後の行（length は 512 未満） */
        return decide(length + 1);
    }
    return count;
}

int main(int argc, char **argv)
{
    unsigned char failed = 0;
    int           index;
    if (argc < 2) {
        lrx_perror("grep", -EINVAL);
        return TROUBLE;
    }
    pattern      = argv[1];
    pattern_size = strlen(pattern);
    for (index = argc < 3 ? 1 : 2; index < argc; index++) {
        int fd     = index < 2 ? STDIN_FD : open(argv[index], O_READ);
        int result = fd;
        if (fd >= 0) {
            label  = argc > 3 ? argv[index] : NULL;
            result = search(fd);
            if (index >= 2 && !broken) {
                int closed = close(fd); /* 読めなかったファイルも閉じる。FD 0 は閉じない */
                if (result == 0) {
                    result = closed;
                }
            }
        }
        if (result < 0) {
            lrx_perror("grep", result);
            if (broken) {
                return TROUBLE;
            }
            failed = 1;
        }
    }
    return failed ? TROUBLE : found ? EXIT_SUCCESS : EXIT_FAILURE;
}
