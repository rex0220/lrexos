/* SPDX-License-Identifier: MIT */
/*
 * lrx_write_all（docs/syscall.md の 7.2、SC-21）。len バイトをすべて書き終えるまで write を繰り返す。
 *
 * - 全部書けたら 0、write がエラーを返したら、その負の値を返す（それまでに書けた分は残る）。
 * - len が 0 なら write を呼ばない。1 回の write には LRX_IO_MAX（32,767）バイトまでを渡す（3.5）。
 * - 長さが 1 以上の write は、1 以上か負の値を返す（3.5）ので、繰り返しは必ず進むか、エラーで終わる。
 */
#include <lrexos.h>

int lrx_write_all(int fd, const void *buf, size_t len)
{
    const char *next = (const char *)buf;
    while (len > 0) {
        size_t chunk   = len > (size_t)LRX_IO_MAX ? (size_t)LRX_IO_MAX : len;
        int    written = write(fd, next, chunk);
        if (written < 0) {
            return written;
        }
        next += written;
        len -= (size_t)written;
    }
    return 0;
}
