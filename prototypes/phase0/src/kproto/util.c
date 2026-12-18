/* SPDX-License-Identifier: MIT */
/* 試作 1b: 小さな文字列・数の関数（--nostdlib。乗除算の補助ルーチンを使わない書き方） */
#include "kproto.h"

uint16_t k_strlen(const char *s)
{
    const char *p = s;
    while (*p != '\0') {
        p++;
    }
    return (uint16_t)(p - s);
}

int8_t k_strcmp(const char *a, const char *b)
{
    while (*a != '\0' && *a == *b) {
        a++;
        b++;
    }
    return (int8_t)((uint8_t)*a > (uint8_t)*b) - (int8_t)((uint8_t)*a < (uint8_t)*b);
}

void k_memcpy(void *dst, const void *src, uint16_t n)
{
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    while (n-- != 0) {
        *d++ = *s++;
    }
}

void k_memset(void *dst, uint8_t value, uint16_t n)
{
    uint8_t *d = (uint8_t *)dst;
    while (n-- != 0) {
        *d++ = value;
    }
}

int32_t k_parse_u16(const char *s, const char **end)
{
    uint32_t value = 0;
    if (*s < '0' || *s > '9') {
        return -1;
    }
    while (*s >= '0' && *s <= '9') {
        /* value * 10 を、シフトと足し算で（__mullong を使わない） */
        value = (value << 3) + (value << 1) + (uint32_t)(*s - '0');
        if (value > 0xFFFFu) {
            return -1;
        }
        s++;
    }
    if (end != 0) {
        *end = s;
    }
    return (int32_t)value;
}

uint8_t k_format_u16(uint16_t value, char *buf)
{
    /* 割り算を使わず、10000・1000・100・10 を引いて数える */
    static const uint16_t powers[4] = {10000u, 1000u, 100u, 10u};
    uint8_t length = 0;
    uint8_t started = 0;
    uint8_t index;
    for (index = 0; index < 4; index++) {
        char digit = '0';
        while (value >= powers[index]) {
            value -= powers[index];
            digit++;
        }
        if (started || digit != '0') {
            buf[length++] = digit;
            started = 1;
        }
    }
    buf[length++] = (char)('0' + value);
    buf[length] = '\0';
    return length;
}
