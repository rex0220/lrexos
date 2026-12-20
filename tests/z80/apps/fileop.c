/* SPDX-License-Identifier: MIT */
/*
 * fileop: ファイルの操作を、引数の順に 1 つずつ行い、結果を FD 2 に 1 行ずつ書く（確認用のアプリ）。
 * パイプの一時ファイルを段のアプリから守ること（docs/syscall.md の SC-29、docs/architecture.md の AD-23。
 * 要件 SH-07）を、本物のシステムコールで確かめる（tests/z80/commands.test.ts）。
 *
 *   fileop <操作> [<引数>] ...
 *     r P  open(P, O_READ)               w P  open(P, O_WRITE)
 *     t P  open(P, O_WRITE | O_TRUNC)    a P  open(P, O_WRITE | O_APPEND)
 *     n P  open(P, O_WRITE | O_CREATE)   u P  unlink(P)
 *     c N  close(N)（N は 0〜9 の 1 文字）
 *     x    FD 0 を終わりまで FD 1 に写す（引数なし。誤りのときだけ、結果の行を出す）
 *
 * 結果の行は「<操作> <引数>: <結果>」。結果は、成功なら戻り値（0〜9 の 1 文字）、失敗ならエラーの文。
 * 開いた FD は閉じない（終わった後に、OS の後始末が閉じる）。
 */
#include <lrexos.h>
#include <string.h>

static char buffer[64];

static void say(const char *text)
{
    (void)lrx_write_all(2, text, strlen(text));
}

static void report(char op, const char *arg, int result)
{
    char one[2];
    one[0] = op;
    one[1] = '\0';
    say(one);
    say(" ");
    say(arg);
    say(": ");
    if (result < 0) {
        say(lrx_strerror(result));
    } else {
        one[0] = (char)('0' + result);
        say(one);
    }
    say("\n");
}

/* FD 0 を終わりまで FD 1 に写す。0 か、負のエラー番号を返す */
static int copy(void)
{
    int length;
    while ((length = read(0, buffer, sizeof buffer)) > 0) {
        int result = lrx_write_all(1, buffer, (size_t)length);
        if (result < 0) {
            return result;
        }
    }
    return length;
}

int main(int argc, char **argv)
{
    int index = 1;
    while (index < argc) {
        char        op = argv[index][0];
        const char *arg;
        int         result;
        if (op == 'x') {
            result = copy();
            if (result < 0) {
                report(op, "-", result);
            }
            index++;
            continue;
        }
        if (index + 1 >= argc) {
            say("usage: fileop <op> [<arg>]...\n");
            return 2;
        }
        arg = argv[index + 1];
        index += 2;
        switch (op) {
        case 'r':
            result = open(arg, O_READ);
            break;
        case 'w':
            result = open(arg, O_WRITE);
            break;
        case 't':
            result = open(arg, O_WRITE | O_TRUNC);
            break;
        case 'a':
            result = open(arg, O_WRITE | O_APPEND);
            break;
        case 'n':
            result = open(arg, O_WRITE | O_CREATE);
            break;
        case 'u':
            result = unlink(arg);
            break;
        case 'c':
            result = close(arg[0] - '0');
            break;
        default:
            say("usage: fileop <op> [<arg>]...\n");
            return 2;
        }
        report(op, arg, result);
    }
    return 0;
}
