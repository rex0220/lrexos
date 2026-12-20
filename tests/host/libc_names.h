/* SPDX-License-Identifier: MIT */
/*
 * ホストのテストで、libc の関数の名前を、ホストの C ライブラリと重ならない名前（libc_<名前>）に変える
 * （docs/syscall.md の SC-30）。
 *
 * - libc の C のソースは、ホストでは -include でこのヘッダを先に読んでコンパイルする（Makefile の test_libc）。
 * - テスト（tests/host/test_libc.c）は、libc のヘッダを読む前にこのヘッダを、読んだ後に libc_names_end.h を読む。
 *   その後は、libc の関数を libc_<名前> で呼び、ホストの関数（printf の中の write など）と取り違えない。
 * - ホストのヘッダが同じ名前のマクロ（putchar など）を定義していることがあるので、消してから定義する。
 * - lrx_ で始まる関数は、ホストの名前と重ならないので、変えない。
 */
#undef exit
#define exit libc_exit
#undef open
#define open libc_open
#undef close
#define close libc_close
#undef read
#define read libc_read
#undef write
#define write libc_write
#undef stat
#define stat libc_stat
#undef unlink
#define unlink libc_unlink
#undef mkdir
#define mkdir libc_mkdir
#undef opendir
#define opendir libc_opendir
#undef readdir
#define readdir libc_readdir
#undef closedir
#define closedir libc_closedir
#undef uname
#define uname libc_uname
#undef putchar
#define putchar libc_putchar
#undef puts
#define puts libc_puts
#undef strlen
#define strlen libc_strlen
#undef strcmp
#define strcmp libc_strcmp
#undef strncmp
#define strncmp libc_strncmp
#undef strcpy
#define strcpy libc_strcpy
#undef strchr
#define strchr libc_strchr
#undef memcpy
#define memcpy libc_memcpy
#undef memset
#define memset libc_memset
#undef memcmp
#define memcmp libc_memcmp
