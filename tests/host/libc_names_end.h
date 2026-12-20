/* SPDX-License-Identifier: MIT */
/*
 * libc_names.h で変えた名前を元に戻す（テストが libc のヘッダを読んだ後に読む）。
 * この後の <名前> はホストの関数、libc_<名前> は libc の関数を指す。
 */
#undef exit
#undef open
#undef close
#undef read
#undef write
#undef stat
#undef unlink
#undef mkdir
#undef opendir
#undef readdir
#undef closedir
#undef uname
#undef putchar
#undef puts
#undef strlen
#undef strcmp
#undef strncmp
#undef strcpy
#undef strchr
#undef memcpy
#undef memset
#undef memcmp
