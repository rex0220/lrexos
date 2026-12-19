/* SPDX-License-Identifier: MIT */
/*
 * 常駐シェル: 入力の繰り返しと、コマンドの実行（docs/architecture.md の 3.2。要件 BOOT-03、SH-01〜SH-05）。
 *
 * Phase 1 には、FD とファイルがまだ無い。リダイレクトと外部コマンドは、仮の動きにしてある
 * （docs/architecture.md の 3.2「コマンドの実行（Phase 1）」）。
 */
#include "shell.h"

#include <lrexos/errno.h>

static char            line[K_LINE_MAX + 1];
static shell_command_t command;

/* 「<コマンド名>: <エラーの文>」と改行を出す（要件 SH-05、ERR-03）。 */
static void put_error(int16_t error)
{
    tty_puts(command.argv[0]);
    tty_puts(": ");
    tty_puts(k_strerror(error));
    tty_puts("\n");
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
        put_error(-ENOSYS);
        return;
    }
    if (builtin_run(&command)) {
        return;
    }
    status = run_external();
    if (status < 0) {
        put_error(status);
    }
}

void shell_run(void)
{
    for (;;) {
        uint8_t error;

        /* カレントディレクトリは Phase 2 で足す。それまでは、いつも / とする。 */
        tty_puts("lrex:/$ ");
        if (tty_read_line(line) < 0) {
            continue; /* Ctrl-C: 行を捨てて、新しいプロンプトへ */
        }
        error = parse_line(line, &command);
        if (error != PARSE_OK) {
            tty_puts("lrex: ");
            tty_puts(parse_error_text(error));
            tty_puts("\n");
            continue;
        }
        if (command.argc != 0) {
            execute();
        }
    }
}
