/* SPDX-License-Identifier: MIT */
/* closedir のシステムコールの包み（docs/syscall.md の 3.11・7.2。SC-10: OS の戻り値をそのまま返す）。 */
#include <lrexos.h>

int closedir(int fd)
{
    lrx_sysargs_t args;
    args.number = LRX_SYS_CLOSEDIR;
    args.a0     = (uint16_t)fd;
    args.a1     = 0;
    args.a2     = 0;
    return lrx_syscall(&args);
}
