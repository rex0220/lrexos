/* SPDX-License-Identifier: MIT */
/*
 * 常駐シェル: 入力の繰り返しと、コマンドの実行（docs/architecture.md の 3.2。要件 BOOT-03、SH-01〜SH-05）。
 *
 * リダイレクトと外部コマンドは、まだ仮の動き（docs/architecture.md の 3.2「コマンドの実行（Phase 1〜3）」）。
 * コマンドの出力は FD 1、エラーの文は FD 2 に書く。プロンプトは tty に直接書く（AD-26）。
 */
#include "shell.h"

#include <lrexos/errno.h>

static char            line[K_LINE_MAX + 1];
static shell_command_t command;

int16_t shell_write(uint16_t fd, const char *s)
{
    uint16_t length = k_strlen(s);
    while (length != 0) {
        /* 長さ 1 以上の k_write は 0 を返さない（docs/syscall.md の 3.5） */
        int16_t written = k_write(fd, (const uint8_t *)s, length);
        if (written < 0) {
            return written;
        }
        s += written;
        length -= (uint16_t)written;
    }
    return 0;
}

void shell_error(const char *name, const char *text)
{
    (void)shell_write(2, name);
    (void)shell_write(2, ": ");
    (void)shell_write(2, text);
    (void)shell_write(2, "\n");
}

/*
 * 外部コマンド（要件 SH-04 の 2・3）。Phase 3 で、パスを解決して program_run を呼ぶ。
 * それまでは、HostFS に接続できていなければ EIO（最終の形と同じ）、できていれば ENOSYS。
 */
static int16_t run_external(void)
{
    if (kernel_storage_status() < 0) {
        return -EIO;
    }
    return -ENOSYS;
}

static void execute(void)
{
    int16_t status;

    /* リダイレクトを開くのは、コマンドを探すより先（Phase 4 で足す。それまでは ENOSYS） */
    if (command.input != 0 || command.output != 0) {
        status = -ENOSYS;
    } else {
        status = builtin_run(&command);
        if (status == BUILTIN_NONE) {
            status = run_external();
        }
    }
    if (status < 0) {
        shell_error(command.argv[0], k_strerror(status));
    }
}

void shell_run(void)
{
    for (;;) {
        uint8_t error;

        /* lrex:<カレントディレクトリ>$ （要件 BOOT-03） */
        tty_puts("lrex:");
        tty_puts(path_cwd);
        tty_puts("$ ");
        if (tty_read_line(line) < 0) {
            continue; /* Ctrl-C: 行を捨てて、新しいプロンプトへ */
        }
        error = parse_line(line, &command);
        if (error != PARSE_OK) {
            shell_error("lrex", parse_error_text(error));
            continue;
        }
        if (command.argc != 0) {
            execute();
        }
    }
}
