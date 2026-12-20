/* SPDX-License-Identifier: MIT */
/*
 * `/dev` の中のパスとデバイス（docs/syscall.md の 4 章。要件 DEV-01〜DEV-06）。
 *
 * - 正規化したパスが `/dev` か、`/dev/` で始まるものは、4.1 の表で答え、HostFS に渡さない（SC-06）。
 * - デバイスは dip・led・null・tty の 4 つ（一覧の順で番号を付ける）。向きは SC-07 の表。
 * - tty（4.2）と /dev/null（4.5）は Phase 2 から、/dev/led（4.3）と /dev/dip（4.4）は Phase 4 Step 3 から。
 *   2 つの状態は、FD の項目の中に持つ（dev_state_t。docs/architecture.md の AD-32）。
 * - 乗除算の補助関数を使わない（OS は持たない。docs/abi-z80.md の AB-06）。
 */
#include <lrexos/bios.h>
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

/* /dev/led の印（4.3）。number は、書きかけの行の数（0〜255） */
#define LED_DIGIT 0x01u /* 行に数字があった */
#define LED_ERROR 0x02u /* 行が誤り（数字でない文字か、255 を超えた数） */

/* /dev/dip の印（4.4）。number は、読んだ値。下の 3 ビットは、返した位置（0〜4） */
#define DIP_READ     0x80u /* 値を読んだ */
#define DIP_POSITION 0x07u

/* /dev/led の行を確定し、状態を初めに戻す。誤りの行なら -EINVAL（LED を変えない）。空の行は何もしない。 */
static int16_t led_end(dev_state_t *state)
{
    uint8_t flags = state->flags;
    uint8_t number = state->number;

    state->flags = 0;
    state->number = 0;
    if ((flags & LED_ERROR) != 0) {
        return -EINVAL;
    }
    if ((flags & LED_DIGIT) != 0) {
        bios_led_write(number);
    }
    return 0;
}

/* /dev/led の write: バイトを順に処理し、誤りの行を確定したら、残りを処理せずに -EINVAL を返す（SC-13）。 */
static int16_t led_write(dev_state_t *state, const uint8_t *buf, uint16_t len)
{
    const uint8_t *end = buf + len;
    while (buf != end) {
        uint8_t digit = (uint8_t)(*buf++ - '0');
        if (digit == (uint8_t)('\n' - '0')) {
            if (led_end(state) < 0) {
                return -EINVAL;
            }
        } else {
            uint8_t number = state->number;
            if (digit > 9 || number > 25 || (number == 25 && digit > 5)) {
                state->flags |= LED_ERROR; /* 数字でない文字（空白・CR・符号を含む）か、255 を超える数 */
            } else {
                state->number = (uint8_t)((number << 3) + (number << 1) + digit); /* × 10 + 数字（255 まで） */
                state->flags |= LED_DIGIT; /* 誤りの印は、行の終わりまで残る（誤りの行の数は使わない） */
            }
        }
    }
    return (int16_t)len;
}

/*
 * /dev/dip の read: 最初の read で値を読み、10 進の数字と LF（2〜4 バイト）を、位置から順に返す。全部を返した後は
 * 0（EOF）。文字列は、読むたびに値から作る。
 */
static int16_t dip_read(dev_state_t *state, uint8_t *buf, uint16_t len)
{
    char    text[6]; /* k_format_u16 は 6 バイト以上を求める。255 は 3 桁と NUL（NUL の所に LF を置く） */
    uint8_t size;
    uint8_t position;
    uint8_t count = 0;

    if ((state->flags & DIP_READ) == 0) {
        state->number = bios_dip_read();
        state->flags = DIP_READ; /* 位置は 0 */
    }
    size = k_format_u16(state->number, text);
    text[size++] = '\n';
    position = state->flags & DIP_POSITION;
    while (position < size && count < len) {
        buf[count++] = (uint8_t)text[position++];
    }
    state->flags = (uint8_t)(DIP_READ | position);
    return count;
}

int16_t dev_read(uint8_t device, dev_state_t *state, uint8_t *buf, uint16_t len)
{
    if (device == DEV_TTY) {
        return tty_read(buf, len);
    }
    if (device == DEV_NULL) {
        return 0; /* いつも EOF（4.5） */
    }
    return dip_read(state, buf, len); /* 読めるデバイスの残りは /dev/dip（向きは open が確かめた。SC-07） */
}

int16_t dev_write(uint8_t device, dev_state_t *state, const uint8_t *buf, uint16_t len)
{
    if (device == DEV_TTY) {
        return tty_write(buf, len);
    }
    if (device == DEV_NULL) {
        return (int16_t)len; /* 捨てる（4.5） */
    }
    return led_write(state, buf, len); /* 書けるデバイスの残りは /dev/led */
}

int16_t dev_close(uint8_t device, dev_state_t *state)
{
    if (device == DEV_LED) {
        return led_end(state); /* 書きかけの行を確定する（4.3）。何も書いていなければ 0 */
    }
    return 0;
}
