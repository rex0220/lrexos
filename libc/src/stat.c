/* SPDX-License-Identifier: MIT */
/* stat のシステムコールの包み（docs/syscall.md の 3.6・7.2。SC-10: OS の戻り値をそのまま返す）。 */
#include <lrexos.h>

int stat(const char *path, lrx_stat_t *st)
{
    lrx_sysargs_t args;
    args.number = LRX_SYS_STAT;
    args.a0     = (uint16_t)(uintptr_t)path;
    args.a1     = (uint16_t)(uintptr_t)st;
    args.a2     = 0;
    return lrx_syscall(&args);
}
