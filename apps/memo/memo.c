/* SPDX-License-Identifier: MIT */
/*
 * memo: 1 行のメモを、ファイルに足す・読む（要件 8.3。docs/syscall.md の SC-34、SC-37）。
 *
 *   lrex:/$ memo buy milk
 *   lrex:/$ memo call Alice at 3
 *   lrex:/$ memo
 *   buy milk
 *   call Alice at 3
 *
 * 見どころ: ファイルを作る・終わりに足す・読む。
 * - 引数があれば、空白 1 つでつないで、/home/memo.txt の終わりに 1 行足す。無ければ、書いてある行を出す。
 * - ファイルは、ほかのコマンドからも使える（memo | grep milk、cat /home/memo.txt）。全部消すには
 *   rm /home/memo.txt。Z80-Lens の Export で、手元に残せる。
 */
#include <lrexos.h>
#include <stdlib.h>
#include <string.h>

#define STDOUT_FD 1
#define MEMO_FILE "/home/memo.txt" /* / から書くので、どのディレクトリで打っても同じファイル */

static const char nothing[] = "No memos yet. Try: memo buy milk\n";
static char       buffer[128];

/* メモを標準出力へ写す。0 か、負のエラー番号を返す */
static int show(void)
{
    int size;
    int fd = open(MEMO_FILE, O_READ);
    if (fd == -ENOENT) {
        return lrx_write_all(STDOUT_FD, nothing, strlen(nothing)); /* 初めて使う人に、使い方を見せる */
    }
    if (fd < 0) {
        return fd;
    }
    while ((size = read(fd, buffer, sizeof buffer)) > 0) {
        int result = lrx_write_all(STDOUT_FD, buffer, (size_t)size);
        if (result < 0) {
            return result; /* 開いたファイルは、終わるときに OS が閉じる */
        }
    }
    if (size == 0) {
        size = close(fd);
    }
    return size < 0 ? size : close(STDOUT_FD); /* 書いた最後の行の失敗は、閉じて初めて分かることがある（/dev/led） */
}

/* argv[1] からの言葉を 1 行にして、メモの終わりに足す。0 か、負のエラー番号を返す */
static int add(int argc, char **argv)
{
    int index  = 1;
    int result = 0;
    int fd     = open(MEMO_FILE, O_WRITE | O_CREATE | O_APPEND); /* 無ければ作り、あれば終わりから書く */
    if (fd < 0) {
        return fd;
    }
    while (result == 0 && index < argc) {
        result = lrx_write_all(fd, argv[index], strlen(argv[index]));
        index++;
        if (result == 0) {
            result = lrx_write_all(fd, index < argc ? " " : "\n", 1);
        }
    }
    return result < 0 ? result : close(fd);
}

int main(int argc, char **argv)
{
    int result = argc > 1 ? add(argc, argv) : show();
    if (result < 0) {
        lrx_perror("memo", result);
        return EXIT_FAILURE;
    }
    return EXIT_SUCCESS;
}
