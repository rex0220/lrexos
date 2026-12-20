/* SPDX-License-Identifier: MIT */
/* open のシステムコールの包み（docs/syscall.md の 3.2・7.2。SC-10: OS の戻り値をそのまま返す）。 */
#include <lrexos.h>

int open(const char *path, int flags)
{
    lrx_sysargs_t args;
    args.number = LRX_SYS_OPEN;
    args.a0     = (uint16_t)(uintptr_t)path;
    args.a1     = (uint16_t)flags;
    args.a2     = 0;
    return lrx_syscall(&args);
}
