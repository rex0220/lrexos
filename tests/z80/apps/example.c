/* SPDX-License-Identifier: MIT */
/*
 * 計画 16.3 の C アプリの例を、書き換えずに置いたもの（要件 SYS-07。docs/syscall.md の 7.3）。
 * argc と argv を使わないので、このファイルだけ warning 85 を消してコンパイルする（docs/abi-z80.md の AB-07）。
 * 下の 6 行は、計画の例と同じ。
 */
#include <stdio.h>
int main(int argc, char **argv)
{
    puts("Hello, LrexOS!");
    return 0;
}
