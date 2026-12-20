/* SPDX-License-Identifier: MIT */
/*
 * hexdump: 入力を 16 進で出す（要件 8.2。docs/syscall.md の 8 章「入力の読み方」、SC-21、SC-23、SC-28、SC-31）。
 *
 *   lrex:/home$ hexdump hello.txt
 *   00000000  48 65 6C 6C 6F 2C 20 4C  72 65 78 4F 53 21 0A 68  |Hello, LrexOS!.h|
 *   00000010  65 78 64 75 6D 70 0A                              |exdump.|
 *
 * - 引数のファイルを順につないだ 1 つの並び（引数が無ければ標準入力）を、16 バイトずつ 1 行に出す。16 バイトに
 *   満たない行は、並びの終わりかエラーまで持ち越す（ファイルの境で行を切らない）。位置は unsigned long で数える。
 * - 1 行を 79 バイトのバッファに作り、1 回の lrx_write_all で書く。左の | は、いつも 61 桁目。
 * - 入力のエラー（開けない・読めない・閉じられない）は、読めた分の行（16 バイトに満たない最後の行を含む）を
 *   出してから、その文を出して 1 で終わる。残りの引数は処理しない。出力のエラーは、その場で文を出して 1 で終わる。
 */
#include <lrexos.h>
#include <stdlib.h>

#define STDIN_FD  0
#define STDOUT_FD 1
#define ROW_BYTES 16

static char          buffer[512];      /* 1 回の read に求める大きさ（cat と同じ） */
static unsigned char bytes[ROW_BYTES]; /* 次の行のバイト */
static unsigned char count;            /* bytes の中のバイトの数 */
static unsigned long position;         /* 次の行の位置（並びの先頭からのバイトの数） */
static char          row[79];          /* 1 行（78 文字と LF） */
static unsigned char broken;           /* 出力のエラーが起きた */

/* bytes の count バイトの行を書く。0 か、負のエラー番号を返す */
static int emit(void)
{
    char         *next = row;
    unsigned char index;
    int           result;
    lrx_format_hex(next, position, 8);
    next += 8;
    *next++ = ' ';
    for (index = 0; index < ROW_BYTES; index++) {
        if ((index & 7) == 0) {
            *next++ = ' '; /* 位置の後と、8 バイトごとの間 */
        }
        if (index < count) {
            lrx_format_hex(next, bytes[index], 2);
        } else {
            next[0] = ' ';
            next[1] = ' ';
        }
        next[2] = ' ';
        next += 3;
    }
    *next++ = ' ';
    *next++ = '|';
    for (index = 0; index < count; index++) {
        unsigned char byte = bytes[index];
        *next++            = (char)(byte >= 0x20 && byte <= 0x7E ? byte : '.');
    }
    *next++ = '|';
    *next++ = '\n';
    result  = lrx_write_all(STDOUT_FD, row, (size_t)(next - row));
    if (result < 0) {
        broken = 1;
    }
    return result;
}

/* fd を終わりまで読み、16 バイトそろうごとに行を出す。0 か、負のエラー番号を返す */
static int dump(int fd)
{
    int size;
    while ((size = read(fd, buffer, sizeof buffer)) > 0) {
        const char *next = buffer;
        do {
            bytes[count++] = (unsigned char)*next++;
            if (count == ROW_BYTES) {
                int result = emit();
                if (result < 0) {
                    return result;
                }
                position += ROW_BYTES;
                count = 0;
            }
        } while (--size != 0);
    }
    return size;
}

int main(int argc, char **argv)
{
    int result = argc < 2 ? dump(STDIN_FD) : 0;
    int index;
    for (index = 1; result == 0 && index < argc; index++) {
        int fd = open(argv[index], O_READ);
        result = fd < 0 ? fd : dump(fd);
        if (result == 0) {
            result = close(fd);
        }
    }
    if (!broken && count > 0) {
        int written = emit(); /* 16 バイトに満たない最後の行（入力のエラーでも、読めた分を出す） */
        if (written < 0) {
            result = written;
        }
    }
    if (result < 0) {
        lrx_perror("hexdump", result);
        return EXIT_FAILURE;
    }
    return EXIT_SUCCESS;
}
