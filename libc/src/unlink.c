/* SPDX-License-Identifier: MIT */
/* unlink のシステムコールの包み（docs/syscall.md の 3.7・7.2。SC-10: OS の戻り値をそのまま返す）。 */
#include <lrexos.h>

int unlink(const char *path)
{
    lrx_sysargs_t args;
    args.number = LRX_SYS_UNLINK;
    args.a0     = (uint16_t)(uintptr_t)path;
    args.a1     = 0;
    args.a2     = 0;
    return lrx_syscall(&args);
}
