/* SPDX-License-Identifier: MIT */
/*
 * 組み込みコマンド（要件 8.1、CMD-01。docs/architecture.md の 3.2「コマンドの実行」）。
 *
 * Phase 2 から 5 本（help・cd・pwd・echo・reboot）。出力は FD 1 に書く（AD-26）。
 * エラーは返すだけで、文はシェル（shell.c）が FD 2 に出す。
 */
#include "shell.h"

#include <lrexos/errno.h>

/* その版で使えるものだけを載せる（docs/architecture.md の AD-19）。 */
static const char help_text[] =
    "Built-in commands:\n"
    "  help            show this help\n"
    "  cd [dir]        change the current directory\n"
    "  pwd             print the current directory\n"
    "  echo [arg...]   print the arguments\n"
    "  reboot          restart the OS\n"
    "External commands (in /bin):\n"
    "  ls [-1] [path]   cat [file...]   cp src dst   rm file...\n"
    "  mkdir dir...   uname   hello [arg...]\n"
    "  grep text [file...]   wc [file...]   head [-n lines] [file]\n"
    "  hexdump [file...]\n"
    "Redirection and pipes:\n"
    "  command < file   command > file   command >> file\n"
    "  command | command\n";

/*
 * カレントディレクトリを変える。引数が無ければ /（要件 CMD-01）。
 * k_stat が path_buf に解決したパスを、ディレクトリと確かめてから写す（AD-25）。誤りなら変えない。
 */
static int16_t cd(uint8_t argc, char *const argv[])
{
    lrx_stat_t  st;
    uint8_t     index = 0;
    const char *path = "/";
    int16_t     status;

    if (argc > 1) {
        path = argv[1];
    }
    status = k_stat(path, &st);
    if (status < 0) {
        return status;
    }
    if (st.type != LRX_TYPE_DIR) {
        return -ENOTDIR;
    }
    while ((path_cwd[index] = path_buf[index]) != '\0') {
        index++;
    }
    return 0;
}

/* カレントディレクトリと改行を出す。 */
static int16_t pwd(void)
{
    int16_t status = shell_write(1, path_cwd);
    if (status < 0) {
        return status;
    }
    return shell_write(1, "\n");
}

/* 引数を 1 つの空白でつなぎ、改行を付けて出す。オプションは無い。最初の誤りで止める。 */
static int16_t echo(uint8_t argc, char *const argv[])
{
    uint8_t index;
    int16_t status;
    for (index = 1; index < argc; index++) {
        if (index > 1) {
            status = shell_write(1, " ");
            if (status < 0) {
                return status;
            }
        }
        status = shell_write(1, argv[index]);
        if (status < 0) {
            return status;
        }
    }
    return shell_write(1, "\n");
}

int16_t builtin_run(uint8_t argc, char *const argv[])
{
    const char *name = argv[0];

    /* 使わない引数は無視する（要件 CMD-01） */
    if (k_streq(name, "help")) {
        return shell_write(1, help_text);
    }
    if (k_streq(name, "cd")) {
        return cd(argc, argv);
    }
    if (k_streq(name, "pwd")) {
        return pwd();
    }
    if (k_streq(name, "echo")) {
        return echo(argc, argv);
    }
    if (k_streq(name, "reboot")) {
        kernel_reboot(); /* 戻らない */
        return 0;
    }
    return BUILTIN_NONE;
}
