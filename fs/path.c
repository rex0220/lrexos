/* SPDX-License-Identifier: MIT */
/*
 * パスの解決（docs/syscall.md の 1.5。要件 FS-01、FS-02）。シェルとシステムコールで同じ関数を使う。
 *
 * 名前を左から 1 つずつ取り出し、名前ごとに (a) 制御文字 → EINVAL、(b) 64 バイト以上 → ENAMETOOLONG、
 * (c) `.` と `..`、(d) 結果に足して 127 バイトを超える → ENAMETOOLONG、の順に行う。
 * (a)・(b) は、後の `..` で消える名前にも行い、(d) は足した時点で判定する。
 * UTF-8 の正しさと深さは、ここでは調べない（SC-20。HostFS が調べる）。
 *
 * 結果とカレントディレクトリは、静的な配列に置く（docs/architecture.md の AD-25）。
 */
#include <lrexos/errno.h>
#include <lrexos/types.h>

#include "../kernel/kernel.h"

char path_cwd[K_PATH_SIZE];
char path_buf[K_PATH_SIZE];

#define NAME_BAD 0xFFu /* name_length: 名前に制御文字がある */

/*
 * `/` か NUL で終わる名前の長さ。64 以上は 64 にそろえる。制御文字（0x01〜0x1F・0x7F）があれば NAME_BAD。
 * 制御文字は、長さによらず名前の全体で調べる（(a) が (b) より先）。
 */
static uint8_t name_length(const char *name)
{
    uint8_t length = 0;
    uint8_t bad = 0;
    uint8_t c;
    while ((c = (uint8_t)*name++) != 0 && c != '/') {
        if (c < 0x20 || c == 0x7F) {
            bad = 1;
        }
        if (length <= LRX_NAME_MAX) {
            length++;
        }
    }
    return bad ? NAME_BAD : length;
}

int16_t path_resolve(const char *path)
{
    uint8_t n = 0; /* path_buf に書いた長さ。ルートは 0 として組み立て、最後に "/" にする */

    if (*path == 0) {
        return -ENOENT;
    }
    if (*path != '/') {
        /* 相対パスは、カレントディレクトリ（正規化した絶対パス）から始める。ルートの "/" は長さ 0 */
        while ((path_buf[n] = path_cwd[n]) != 0) {
            n++;
        }
        if (n == 1) {
            n = 0;
        }
    }
    for (;;) {
        uint8_t length;

        while (*path == '/') { /* 重なった `/` と、末尾の `/` は無視する */
            path++;
        }
        if (*path == 0) {
            break;
        }
        length = name_length(path);
        if (length == NAME_BAD) {
            return -EINVAL; /* (a) */
        }
        if (length > LRX_NAME_MAX) {
            return -ENAMETOOLONG; /* (b) */
        }
        if (path[0] == '.' && (length == 1 || (length == 2 && path[1] == '.'))) {
            if (length == 2) {
                /* (c) `..`: 最後の名前を取り除く（ルートではルートのまま） */
                while (n != 0 && path_buf[--n] != '/') {
                }
            }
            path += length; /* (c) `.` は飛ばす */
            continue;
        }
        if (n + length >= LRX_PATH_MAX) {
            return -ENAMETOOLONG; /* (d): `/` と名前を足すと 127 バイトを超える */
        }
        path_buf[n++] = '/';
        do {
            path_buf[n++] = *path++;
        } while (--length != 0);
    }
    if (n == 0) {
        path_buf[n++] = '/';
    }
    path_buf[n] = 0;
    return (int16_t)n;
}
