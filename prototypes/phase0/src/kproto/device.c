/* SPDX-License-Identifier: MIT */
/*
 * 試作 1b: /dev の機器（固定の表。HostFS には実体を作らない）。
 * /dev/led へは 10 進の文字（0〜255）を書く。数は、改行か close で決まる（write が分かれてもよい）。
 * /dev/dip は、開くたびに「10 進の値 + 改行」を 1 回だけ返し、その後は EOF。
 */
#include "kernel.h"

#define LED_PENDING 0x8000u
#define LED_BAD 0x4000u
#define DIP_DONE 1u

static int16_t tty_dev_read(uint8_t *buf, uint16_t len, uint16_t *state)
{
    (void)state;
    return tty_read(buf, len);
}

static int16_t tty_dev_write(const uint8_t *buf, uint16_t len, uint16_t *state)
{
    (void)state;
    tty_write((const char *)buf, len);
    return (int16_t)len;
}

static int16_t null_read(uint8_t *buf, uint16_t len, uint16_t *state)
{
    (void)buf;
    (void)len;
    (void)state;
    return 0;
}

static int16_t null_write(const uint8_t *buf, uint16_t len, uint16_t *state)
{
    (void)buf;
    (void)state;
    return (int16_t)len;
}

static int16_t led_finish(uint16_t *state)
{
    uint16_t value = *state;
    *state = 0;
    if ((value & LED_PENDING) == 0) {
        return 0;
    }
    if ((value & LED_BAD) != 0 || (value & 0x3FFFu) > 255u) {
        return -E_INVAL;
    }
    led_out((uint8_t)value);
    return 0;
}

static int16_t led_write(const uint8_t *buf, uint16_t len, uint16_t *state)
{
    uint16_t index;
    for (index = 0; index < len; index++) {
        uint8_t c = buf[index];
        if (c >= '0' && c <= '9') {
            uint16_t value = *state & 0x3FFFu;
            value = (uint16_t)((value << 3) + (value << 1) + (c - '0'));
            if (value > 999u) {
                value = 999u; /* 255 を越えたら、どのみち誤り */
            }
            *state = (uint16_t)((*state & (LED_PENDING | LED_BAD)) | value | LED_PENDING);
        } else if (c == '\n') {
            int16_t result = led_finish(state);
            if (result < 0) {
                return result;
            }
        } else if (c != ' ' && c != '\r') {
            *state |= LED_BAD | LED_PENDING;
        }
    }
    return (int16_t)len;
}

static int16_t dip_read(uint8_t *buf, uint16_t len, uint16_t *state)
{
    char text[6];
    uint8_t length;
    if (*state == DIP_DONE) {
        return 0;
    }
    length = k_format_u16(dip_in(), text);
    text[length++] = '\n';
    if (length > len) {
        return -E_INVAL;
    }
    k_memcpy(buf, text, length);
    *state = DIP_DONE;
    return (int16_t)length;
}

static const device_t devices[] = {
    {"tty", tty_dev_read, tty_dev_write, 0},
    {"led", null_read, led_write, led_finish},
    {"dip", dip_read, 0, 0},
    {"null", null_read, null_write, 0},
};

const device_t *device_find(const char *path)
{
    uint8_t index;
    if (path[0] != '/' || path[1] != 'd' || path[2] != 'e' || path[3] != 'v' || path[4] != '/') {
        return 0;
    }
    for (index = 0; index < sizeof devices / sizeof devices[0]; index++) {
        if (k_strcmp(path + 5, devices[index].name) == 0) {
            return &devices[index];
        }
    }
    return 0;
}

uint8_t device_count(void)
{
    return (uint8_t)(sizeof devices / sizeof devices[0]);
}

const device_t *device_at(uint8_t index)
{
    return &devices[index];
}
