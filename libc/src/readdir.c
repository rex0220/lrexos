/* SPDX-License-Identifier: MIT */
/* readdir のシステムコールの包み（docs/syscall.md の 3.10・7.2。SC-10: OS の戻り値をそのまま返す）。 */
#include <lrexos.h>

int readdir(int fd, lrx_dirent_t *ent)
{
    lrx_sysargs_t args;
    args.number = LRX_SYS_READDIR;
    args.a0     = (uint16_t)fd;
    args.a1     = (uint16_t)(uintptr_t)ent;
    args.a2     = 0;
    return lrx_syscall(&args);
}
