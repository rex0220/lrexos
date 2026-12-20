/* SPDX-License-Identifier: MIT */
/*
 * rm: ファイルを消す（要件 8.2。docs/syscall.md の 8 章、SC-24、SC-31、SC-33）。
 *
 *   lrex:/home$ rm a.txt b.txt
 *
 * - 引数のファイルを、順に 1 つずつ unlink する。引数が無ければ EINVAL（SC-24）。
 * - 失敗したら、その文を出して、残りの引数を続ける。1 つでも失敗したら 1 で終わる（SC-33）。
 * - ディレクトリは消せない（EISDIR）。開いているファイルは消せない（EBUSY）。
 */
#include <lrexos.h>
#include <stdlib.h>

int main(int argc, char **argv)
{
    int status = EXIT_SUCCESS;
    int index;
    if (argc < 2) {
        lrx_perror("rm", -EINVAL);
        return EXIT_FAILURE;
    }
    for (index = 1; index < argc; index++) {
        int result = unlink(argv[index]);
        if (result < 0) {
            lrx_perror("rm", result);
            status = EXIT_FAILURE;
        }
    }
    return status;
}
