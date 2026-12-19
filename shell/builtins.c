/* SPDX-License-Identifier: MIT */
/*
 * 組み込みコマンド（要件 8.1、CMD-01。docs/architecture.md の 3.2「コマンドの実行」）。
 *
 * Phase 1 は help・echo・reboot。cd・pwd は、ファイルを扱う Phase 2 で足す。
 * 出力は、Phase 1 では tty に直接書く（Phase 2 から、FD 1 を通す）。
 */
#include "shell.h"

/* その版で使えるものだけを載せる（docs/architecture.md の AD-19）。 */
static const char help_text[] =
    "Built-in commands:\n"
    "  help            show this help\n"
    "  echo [arg...]   print the arguments\n"
    "  reboot          restart the OS\n";

/* 引数を 1 つの空白でつなぎ、改行を付けて出す。オプションは無い。 */
static void echo(const shell_command_t *command)
{
    uint8_t index;
    for (index = 1; index < command->argc; index++) {
        if (index > 1) {
            tty_puts(" ");
        }
        tty_puts(command->argv[index]);
    }
    tty_puts("\n");
}

uint8_t builtin_run(const shell_command_t *command)
{
    const char *name = command->argv[0];

    /* 使わない引数は無視する（要件 CMD-01） */
    if (k_streq(name, "help")) {
        tty_puts(help_text);
        return 1;
    }
    if (k_streq(name, "echo")) {
        echo(command);
        return 1;
    }
    if (k_streq(name, "reboot")) {
        kernel_reboot(); /* 戻らない */
        return 1;
    }
    return 0;
}
