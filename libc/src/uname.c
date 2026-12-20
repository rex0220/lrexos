/* SPDX-License-Identifier: MIT */
/* uname のシステムコールの包み（docs/syscall.md の 3.12・7.2。SC-10: OS の戻り値をそのまま返す）。 */
#include <lrexos.h>

int uname(lrx_utsname_t *name)
{
    lrx_sysargs_t args;
    args.number = LRX_SYS_UNAME;
    args.a0     = (uint16_t)(uintptr_t)name;
    args.a1     = 0;
    args.a2     = 0;
    return lrx_syscall(&args);
}
