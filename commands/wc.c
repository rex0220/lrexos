/* SPDX-License-Identifier: MIT */
/*
 * wc: 行・語・バイトの数を出す（要件 8.2。docs/syscall.md の 8 章「入力の読み方」、SC-21、SC-23、SC-26、SC-31）。
 *
 *   lrex:/home$ wc a.txt b.bin
 *         3      12      80 a.txt
 *         1       2 1048576 b.bin
 *         4      14 1048656 total
 *
 * - 行の数は LF の数、語の数は、区切りの文字（空白・TAB・LF・VT・FF・CR）で区切った、空でない並びの数。
 *   語の途中かどうかは、ファイルごとに初めに戻す。
 * - 数は unsigned long で数え、7 桁の幅で右にそろえる（超えたら幅を広げる）。名前があれば、後ろに付ける。
 *   引数が無ければ標準入力を数え、名前を出さない。2 つ以上なら、最後に合計の行（total）を出す。
 * - ファイルの行は、そのファイルを閉じ終えてから、1 行を 1 回の lrx_write_all で出す。
 * - 入力のエラー（開けない・読めない・閉じられない）は、その文を出して次のファイルへ進み、最後に 1 で終わる。
 *   そのファイルの行は出さず、合計にも数えない。読めなかったファイルも閉じる（文は、最初のエラーの 1 つだけ）。
 * - 出力のエラーは、その場で文を出して 1 で終わる。
 */
#include <lrexos.h>
#include <stdlib.h>
#include <string.h>

#define STDIN_FD  0
#define STDOUT_FD 1
#define WIDTH     7  /* 数の幅（SC-26） */
#define NUMBER    10 /* 32 ビットの数の、いちばん長い桁の数 */
#define NAME      127 /* 引数の文字列の、いちばん長い長さ（コマンド行が 127 文字まで。executable-format.md） */

/* 数の順（行・語・バイト） */
#define LINES 0
#define WORDS 1
#define BYTES 2

static char          buffer[512]; /* 1 回の read に求める大きさ（cat と同じ） */
static unsigned long counts[3];
static unsigned long totals[3];
static char          row[3 * NUMBER + 2 + 1 + NAME + 1]; /* 数の 3 つ・間の空白 2 つ・空白・名前・LF */

/* fd を終わりまで読み、counts に数える。0 か、負のエラー番号を返す */
static int count(int fd)
{
    unsigned long lines = 0;
    unsigned long words = 0;
    unsigned long bytes = 0;
    unsigned char inside = 0; /* 語の途中 */
    int           size;
    while ((size = read(fd, buffer, sizeof buffer)) > 0) {
        const unsigned char *next = (const unsigned char *)buffer;
        bytes += (unsigned int)size;
        do {
            unsigned char byte = *next++;
            if (byte == '\n') {
                lines++;
            }
            if (byte == ' ' || (byte >= '\t' && byte <= '\r')) {
                inside = 0;
            } else if (!inside) {
                inside = 1;
                words++;
            }
        } while (--size != 0);
    }
    counts[LINES] = lines;
    counts[WORDS] = words;
    counts[BYTES] = bytes;
    return size;
}

/* counts を totals に足す */
static void add_totals(void)
{
    const unsigned long *from = counts;
    unsigned long       *to   = totals;
    unsigned char        index;
    for (index = 0; index < 3; index++) {
        *to++ += *from++;
    }
}

/* row の next に、value を幅 7 で右にそろえて書く。続きの位置を返す */
static char *put_number(char *next, unsigned long value)
{
    char digits[NUMBER + 1];
    int  size = lrx_format_dec(digits, value);
    int  pad  = size;
    /* for (pad = size; pad < WIDTH; pad++) の形にしない（SDCC 4.6.0 は、7 桁以上で最初の判定を落としたコードを
       出す。docs/abi-z80.md AB-09） */
    while (pad < WIDTH) {
        *next++ = ' ';
        pad++;
    }
    memcpy(next, digits, (size_t)size);
    return next + size;
}

/* 3 つの数と名前（無ければ NULL）の 1 行を書く。0 か、負のエラー番号を返す */
static int print(const unsigned long *values, const char *name)
{
    char         *next = row;
    unsigned char index;
    for (index = 0; index < 3; index++) {
        if (index > 0) {
            *next++ = ' ';
        }
        next = put_number(next, values[index]);
    }
    if (name != NULL) {
        size_t size = strlen(name);
        *next++     = ' ';
        memcpy(next, name, size);
        next += size;
    }
    *next++ = '\n';
    return lrx_write_all(STDOUT_FD, row, (size_t)(next - row));
}

int main(int argc, char **argv)
{
    unsigned char failed  = 0;
    int           written = 0; /* 出力の結果 */
    int           index;
    /* index 0 は、引数が無いときの標準入力（名前を出さない。閉じない） */
    for (index = argc < 2 ? 0 : 1; written == 0 && index < argc; index++) {
        int fd     = index == 0 ? STDIN_FD : open(argv[index], O_READ);
        int result = fd;
        if (fd >= 0) {
            result = count(fd);
            if (index > 0) {
                int closed = close(fd); /* 読めなかったファイルも閉じる */
                if (result == 0) {
                    result = closed;
                }
            }
        }
        if (result < 0) {
            lrx_perror("wc", result);
            failed = 1;
            continue;
        }
        add_totals();
        written = print(counts, index == 0 ? NULL : argv[index]);
    }
    if (written == 0 && argc > 2) {
        written = print(totals, "total");
    }
    if (written < 0) {
        lrx_perror("wc", written);
        return EXIT_FAILURE;
    }
    return failed ? EXIT_FAILURE : EXIT_SUCCESS;
}
