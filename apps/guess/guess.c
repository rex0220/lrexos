/* SPDX-License-Identifier: MIT */
/*
 * guess: 利用者が思い浮かべた 0〜255 の数を、8 回の質問で当てる（要件 8.3。docs/syscall.md の SC-34、SC-36）。
 *
 *   lrex:/$ guess
 *   Think of a number from 0 to 255. I will find it in 8 questions.
 *   Answer y (yes) or n (no), and press Enter.
 *   Is it 128 or more? y
 *   Is it 192 or more? n
 *   ...
 *   Your number is 130.
 *
 * 見どころ: 0〜255 の数は 8 つのビットで、1 回の答えで 1 つのビットが決まる。
 * - 上のビットから順に、「分かったビットに、このビットを足した数」以上かを尋ねる。y ならそのビットは 1、n なら 0。
 * - 尋ねている数を LED にも出す。LED の点いた所が、そのまま 2 進の数になる。
 */
#include <lrexos.h>
#include <stdlib.h>
#include <string.h>

#define STDIN_FD  0
#define STDOUT_FD 1

/* read_answer の結果。'y' と 'n' のほか。負の値はエラー */
#define ANSWER_END   0   /* 入力の終わり（行の先頭の Ctrl-D、ファイルの終わり） */
#define ANSWER_OTHER '?' /* y でも n でもない行 */

static const char intro[] = "Think of a number from 0 to 255. I will find it in 8 questions.\n"
                            "Answer y (yes) or n (no), and press Enter.\n";

/* text を標準出力に書く。0 か、負のエラー番号を返す */
static int put(const char *text)
{
    return lrx_write_all(STDOUT_FD, text, strlen(text));
}

/* before と number と after を、続けて標準出力に書く。0 か、負のエラー番号を返す */
static int put_number(const char *before, unsigned int number, const char *after)
{
    char digits[11];
    int  result = put(before);
    (void)lrx_format_dec(digits, number);
    if (result == 0) {
        result = put(digits);
    }
    if (result == 0) {
        result = put(after);
    }
    return result;
}

/* number を LED に出す。0 か、負のエラー番号を返す */
static int show(int led, unsigned int number)
{
    char line[12]; /* 数と LF */
    int  length = lrx_format_dec(line, number);
    line[length] = '\n';
    return lrx_write_all(led, line, (size_t)length + 1);
}

/* 標準入力から 1 行を読み、答えを返す。1 バイトずつ読むので、次の行を読みすぎない（入力がファイルでも同じ） */
static int read_answer(void)
{
    char character;
    int  answer = ANSWER_END; /* まだ 1 文字も読んでいない */
    int  size;
    while ((size = read(STDIN_FD, &character, 1)) > 0) {
        if (character == '\n') {
            return answer == ANSWER_END ? ANSWER_OTHER : answer; /* 空の行は、答えではない */
        }
        if (answer == ANSWER_END && (character == 'y' || character == 'n')) {
            answer = character;
        } else {
            answer = ANSWER_OTHER;
        }
    }
    return size < 0 ? size : answer; /* LF で終わらない最後の行も、1 行と見る */
}

/* 8 回尋ねて、数を当てる。0 か、負のエラー番号を返す。入力が終わったら EXIT_FAILURE */
static int play(int led)
{
    unsigned int known  = 0;    /* 分かったビット */
    unsigned int bit    = 0x80; /* 今の質問で決めるビット */
    int          result = put(intro);
    while (result == 0 && bit != 0) {
        unsigned int asked = known | bit;
        result = show(led, asked);
        if (result == 0) {
            result = put_number("Is it ", asked, " or more? ");
        }
        if (result == 0) {
            result = read_answer();
        }
        if (result == ANSWER_END) {
            result = put("\n"); /* 質問の行を閉じる */
            return result < 0 ? result : EXIT_FAILURE;
        }
        if (result == ANSWER_OTHER) {
            result = put("Please answer y or n.\n"); /* bit を変えないので、同じことを尋ね直す */
        } else if (result > 0) {
            if (result == 'y') {
                known = asked;
            }
            bit >>= 1;
            result = 0;
        }
    }
    if (result == 0) {
        result = show(led, known);
    }
    if (result == 0) {
        result = put_number("Your number is ", known, ".\n");
    }
    return result;
}

int main(void)
{
    int led    = open("/dev/led", O_WRITE);
    int result = led < 0 ? led : play(led);
    if (result < 0) {
        lrx_perror("guess", result);
    }
    return result == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
