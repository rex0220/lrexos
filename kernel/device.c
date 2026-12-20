/* SPDX-License-Identifier: MIT */
/*
 * `/dev` の中のパスとデバイス（docs/syscall.md の 4 章。要件 DEV-01、DEV-04、DEV-06）。
 *
 * - 正規化したパスが `/dev` か、`/dev/` で始まるものは、4.1 の表で答え、HostFS に渡さない（SC-06）。
 * - デバイスは dip・led・null・tty の 4 つ（一覧の順で番号を付ける）。向きは SC-07 の表。
 * - Phase 2 は、tty（4.2）と /dev/null（4.5）を読み書きする。/dev/led（4.3）と /dev/dip（4.4）の読み書きは
 *   Phase 4 で足す。それまでは ENOSYS を返す（docs/architecture.md の 10 章）。
 */
#include <lrexos/errno.h>
#include <lrexos/types.h>

#include "kernel.h"

static const char *const names[DEV_COUNT] = {"dip", "led", "null", "tty"};
static const uint8_t     modes[DEV_COUNT] = {O_READ, O_WRITE, O_READ | O_WRITE, O_READ | O_WRITE};

/*
 * 4.1 の表の、`/dev`・`/dev/<デバイス>`・`/dev/<無い名前>` の行（列は DEV_OP_*）。
 * 0 は、エラーにならないます（DEV_PATH_DIR か DEV_PATH_DEVICE + 番号を返す）。
 * `/dev/<デバイス>/…` は、どの列も ENOTDIR、`/dev/<無い名前>/…` は、どの列も ENOENT。
 */
static const uint8_t errors[3][DEV_OPS] = {
    /* open, open+作る, stat, unlink, mkdir, opendir */
    {EISDIR, EISDIR, 0, EISDIR, EEXIST, 0},           /* /dev */
    {0, 0, 0, EINVAL, EEXIST, ENOTDIR},               /* /dev/<デバイス> */
    {ENOENT, EINVAL, ENOENT, ENOENT, EINVAL, ENOENT}, /* /dev/<無い名前> */
};

int16_t dev_path(uint8_t op)
{
    const char *p = path_buf;
    uint8_t     row = 0;
    uint8_t     number = 0;

    if (p[0] != '/' || p[1] != 'd' || p[2] != 'e' || p[3] != 'v') {
        return 0;
    }
    p += 4;
    if (*p == '/') {
        p++; /* 正規化したパスなので、`/dev/` の後ろには 1 バイト以上の名前がある */
        for (number = 0; number < DEV_COUNT; number++) {
            const char *a = names[number];
            const char *b = p;
            while (*a != 0 && *a == *b) {
                a++;
                b++;
            }
            if (*a == 0 && (*b == 0 || *b == '/')) {
                break;
            }
        }
        row = number < DEV_COUNT ? 1 : 2;
        while (*p != 0) {
            if (*p++ == '/') {
                return row == 1 ? -ENOTDIR : -ENOENT; /* その下（…）の行 */
            }
        }
    } else if (*p != 0) {
        return 0; /* `/devx` などは、`/dev` の外 */
    }
    if (errors[row][op] != 0) {
        return -(int16_t)errors[row][op];
    }
    return row == 0 ? DEV_PATH_DIR : DEV_PATH_DEVICE + number;
}

uint8_t dev_modes(uint8_t device)
{
    return modes[device];
}

void dev_entry(uint8_t device, lrx_dirent_t *ent)
{
    const char *name = names[device];
    uint8_t     i = 0;

    ent->type = LRX_TYPE_DEV;
    ent->size = 0;
    do {
        ent->name[i] = name[i];
    } while (name[i++] != 0);
}

int16_t dev_read(uint8_t device, uint8_t *buf, uint16_t len)
{
    if (device == DEV_TTY) {
        return tty_read(buf, len);
    }
    if (device == DEV_NULL) {
        return 0; /* いつも EOF（4.5） */
    }
    return -ENOSYS; /* /dev/dip は Phase 4 */
}

int16_t dev_write(uint8_t device, const uint8_t *buf, uint16_t len)
{
    if (device == DEV_TTY) {
        return tty_write(buf, len);
    }
    if (device == DEV_NULL) {
        return (int16_t)len; /* 捨てる（4.5） */
    }
    return -ENOSYS; /* /dev/led は Phase 4 */
}
