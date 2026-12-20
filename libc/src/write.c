/* SPDX-License-Identifier: MIT */
/* write のシステムコールの包み（docs/syscall.md の 3.5・7.2。SC-10: OS の戻り値をそのまま返す）。 */
#include <lrexos.h>

int write(int fd, const void *buf, size_t len)
{
    lrx_sysargs_t args;
    args.number = LRX_SYS_WRITE;
    args.a0     = (uint16_t)fd;
    args.a1     = (uint16_t)(uintptr_t)buf;
    args.a2     = (uint16_t)len;
    return lrx_syscall(&args);
}
