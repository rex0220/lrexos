/* SPDX-License-Identifier: MIT */
/*
 * mkdir: ディレクトリを作る。親のディレクトリは既にあること（要件 8.2。docs/syscall.md の 8 章、SC-24、SC-31、
 * SC-33）。
 *
 *   lrex:/home$ mkdir work work/src
 *
 * - 引数のディレクトリを、順に 1 つずつ作る（前の引数で作った親の下にも作れる）。引数が無ければ EINVAL（SC-24）。
 * - 失敗したら、その文を出して、残りの引数を続ける。1 つでも失敗したら 1 で終わる（SC-33。rm と同じ）。
 */
#include <lrexos.h>
#include <stdlib.h>

int main(int argc, char **argv)
{
    int status = EXIT_SUCCESS;
    int index;
    if (argc < 2) {
        lrx_perror("mkdir", -EINVAL);
        return EXIT_FAILURE;
    }
    for (index = 1; index < argc; index++) {
        int result = mkdir(argv[index]);
        if (result < 0) {
            lrx_perror("mkdir", result);
            status = EXIT_FAILURE;
        }
    }
    return status;
}
