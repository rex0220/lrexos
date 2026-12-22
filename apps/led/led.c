/* SPDX-License-Identifier: MIT */
/*
 * led: LED に 0〜255 の数を、1 つずつ増やしながら出し続ける（要件 8.3。docs/syscall.md の SC-34、SC-35）。
 *
 *   lrex:/$ led
 *   Counting on the LEDs. Press Ctrl-C to stop.
 *   ^C
 *
 * 見どころ: デバイスも、ファイルと同じ open と write で使える。
 * - /dev/led には、0〜255 の 10 進の数を 1 行に 1 つ書く。数の 8 つのビットが、8 つの LED になる。
 * - 時計のシステムコールは無いので、空回りで待つ。
 * - 終わりは Ctrl-C だけ。write を呼ぶたびに、OS が Ctrl-C を見る。開いたファイルは、終わるときに OS が閉じる。
 */
#include <lrexos.h>
#include <stdlib.h>
#include <string.h>

#define STDOUT_FD 1
#define DELAY     2700u /* 空回りの回数。4 MHz で、1 つ進むのに約 0.13 秒 */

static const char message[] = "Counting on the LEDs. Press Ctrl-C to stop.\n";

/* volatile は、コンパイラが「何もしない繰り返し」を消さないように付ける */
static void wait(void)
{
    volatile unsigned int count = DELAY;
    while (count != 0) {
        count--;
    }
}

int main(void)
{
    unsigned char value  = 0; /* 8 ビットなので、255 の次は 0 に戻る */
    int           led    = open("/dev/led", O_WRITE);
    int           result = led < 0 ? led : lrx_write_all(STDOUT_FD, message, strlen(message));
    while (result == 0) {
        char line[12]; /* 数と LF */
        int  length = lrx_format_dec(line, value);
        line[length] = '\n';
        result = lrx_write_all(led, line, (size_t)length + 1);
        value++;
        wait();
    }
    /* ここに来るのは、エラーのときだけ */
    lrx_perror("led", result);
    return EXIT_FAILURE;
}
