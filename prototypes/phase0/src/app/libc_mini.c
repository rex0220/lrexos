/* SPDX-License-Identifier: MIT */
/* 試作 1a / 1b: 最小の C ライブラリの一部（システムコールのスタブ）。 */
#include <stdint.h>

typedef struct {
    uint8_t number;
    uint16_t a0;
    uint16_t a1;
    uint16_t a2;
} lrx_sysargs_t;

int16_t lrx_syscall(lrx_sysargs_t *args);

#define SYS_EXIT 0
#define SYS_WRITE 4
#define SYS_UNAME 11

static int16_t call3(uint8_t number, uint16_t a0, uint16_t a1, uint16_t a2)
{
    lrx_sysargs_t args;
    args.number = number;
    args.a0 = a0;
    args.a1 = a1;
    args.a2 = a2;
    return lrx_syscall(&args);
}

void exit(int16_t status)
{
    call3(SYS_EXIT, (uint16_t)status, 0, 0);
    for (;;) {
    }
}

int16_t write(int16_t fd, const void *buf, uint16_t len)
{
    return call3(SYS_WRITE, (uint16_t)fd, (uint16_t)buf, len);
}

int16_t uname_text(char *buf, uint16_t size)
{
    return call3(SYS_UNAME, (uint16_t)buf, size, 0);
}

int16_t puts(const char *s)
{
    const char *p = s;
    while (*p != '\0') {
        p++;
    }
    if (write(1, s, (uint16_t)(p - s)) < 0 || write(1, "\n", 1) < 0) {
        return -1;
    }
    return 0;
}
