/* SPDX-License-Identifier: MIT */
/*
 * ls: ディレクトリの中の名前を、2 つの空白で区切って 1 行に出す。-1 なら、1 行に 1 つずつ出す（要件 8.2、CMD-03。
 * docs/syscall.md の 8 章、SC-21、SC-24、SC-31、SC-32）。
 *
 *   lrex:/$ ls
 *   bin  dev  etc  home  tmp
 *   lrex:/$ ls -1 /home
 *   readme.txt
 *   lrex:/$ ls /home/readme.txt
 *   /home/readme.txt
 *
 * - -1 は、最初の引数のときだけオプションとして読む（ほかの位置の -1 は名前。CMD-03）。
 * - 引数のパスが無ければ、カレントディレクトリ（.）。パスが 2 つ以上なら EINVAL（-1 は数えない。SC-24）。
 * - ファイルかデバイスを指定したら、打たれたままの引数と LF を出す（-1 の有無によらない。開かない）。
 * - 一覧は、OS と HostFS が名前のバイト順で返すので、並べ替えない（要件 FS-07）。名前は 1 つずつ書き、
 *   貯めない（SC-32）。
 */
#include <lrexos.h>
#include <stdlib.h>
#include <string.h>

#define STDOUT_FD 1

static lrx_dirent_t entry;
static int          one_per_line; /* -1 */

/* text を標準出力に書く。0 か、負のエラー番号を返す */
static int put(const char *text, size_t length)
{
    return lrx_write_all(STDOUT_FD, text, length);
}

/*
 * ディレクトリの中の名前を出す。0 か、負のエラー番号（入力と出力のどちらのエラーも）を返す。
 * readdir が名前を出した後でエラーを返したら、先に行を LF で終える（SC-32。-1 では、行は既に LF で終わっている）。
 */
static int list(const char *path)
{
    int fd      = opendir(path);
    int written = 0;
    int result;
    if (fd < 0) {
        return fd;
    }
    while ((result = readdir(fd, &entry)) > 0) {
        if (written && !one_per_line && (result = put("  ", 2)) < 0) {
            return result;
        }
        if ((result = put(entry.name, strlen(entry.name))) < 0) {
            return result;
        }
        if (one_per_line && (result = put("\n", 1)) < 0) {
            return result;
        }
        written = 1;
    }
    if (written && !one_per_line) {
        int newline = put("\n", 1);
        if (newline < 0) {
            return newline;
        }
    }
    if (result < 0) {
        return result;
    }
    return closedir(fd);
}

int main(int argc, char **argv)
{
    int         first = argc > 1 && strcmp(argv[1], "-1") == 0 ? 2 : 1; /* 最初のパスの位置 */
    const char *path = argc > first ? argv[first] : ".";
    lrx_stat_t  st;
    int         result;
    one_per_line = first == 2;
    if (argc > first + 1) {
        result = -EINVAL;
    } else if ((result = stat(path, &st)) < 0) {
        /* 下で文を出す */
    } else if (st.type != LRX_TYPE_DIR) {
        if ((result = put(path, strlen(path))) == 0) {
            result = put("\n", 1);
        }
    } else {
        result = list(path);
    }
    if (result < 0) {
        lrx_perror("ls", result);
        return EXIT_FAILURE;
    }
    return EXIT_SUCCESS;
}
