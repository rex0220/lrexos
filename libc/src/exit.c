/* SPDX-License-Identifier: MIT */
/*
 * exit のシステムコールの包み（docs/syscall.md の 3.1・7.2）。戻らない。
 * アプリが動いている間の exit は戻らないが、万一戻っても、呼んだ側へは戻らずに、その場で止まり続ける。
 */
#include <lrexos.h>

void exit(int status)
{
    lrx_sysargs_t args;
    args.number = LRX_SYS_EXIT;
    args.a0     = (uint16_t)status;
    args.a1     = 0;
    args.a2     = 0;
    (void)lrx_syscall(&args);
    for (;;) {
    }
}
