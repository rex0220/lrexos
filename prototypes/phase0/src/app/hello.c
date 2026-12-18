/* SPDX-License-Identifier: MIT */
/* 試作 1a / 1b: 外部の C プログラム（引数を出し、uname のシステムコールも使う）。 */
#include <stdint.h>

int16_t puts(const char *s);
int16_t uname_text(char *buf, uint16_t size);

static char text[40];
static uint16_t calls; /* BSS（カーネルが 0 にする） */

int main(int argc, char **argv)
{
    int index;
    puts("Hello, LrexOS!");
    for (index = 1; index < argc; index++) {
        puts(argv[index]);
    }
    if (uname_text(text, sizeof text) > 0) {
        puts(text);
    }
    calls++;
    return calls == 1 ? 7 : 9; /* 終わりの値（BSS が 0 から始まったか） */
}
