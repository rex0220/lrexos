/* SPDX-License-Identifier: MIT */
/*
 * 常駐シェル: 入力の繰り返しと、コマンドの実行（docs/architecture.md の 3.2。要件 BOOT-03、SH-01〜SH-06）。
 *
 * リダイレクトは、コマンドを探す前に開き、入力を FD 0 に置き、出力を保留してから FD 1 に置く（AD-31。
 * パイプの行と同じ道の、段が 1 つの場合。AD-23）。
 * 外部コマンドは、要件 SH-04 の順に探して program_run で動かす（AD-28）。どのコマンドの前後にも、
 * FD 0〜2 の控えと後始末（AD-06）を行う。
 * コマンドの出力は FD 1、エラーの文は FD 2 に書く。プロンプトは tty に直接書く（AD-26）。
 */
#include "shell.h"

#include <lrexos/errno.h>

static char            line[K_LINE_MAX + 1];
static shell_command_t command;
static char            program_path[5 + K_LINE_MAX + 1]; /* "/bin/" と名前と NUL（AD-28） */
static k_fd_entry_t    held_output;                      /* 保留の出力（AD-31）。空の項目は「無い」 */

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
 * 外部コマンド（要件 SH-04 の 2・3。AD-28）: 名前に `/` があればそのパス、無ければ /bin/<名前>。
 * 正規化は、program_run が呼ぶ k_* が行う。終了コード（0〜255）か、負のエラー番号を返す。
 */
/* in を out に NUL まで写し、写した NUL の位置を返す */
static char *copy(char *out, const char *in)
{
    while ((*out = *in++) != '\0') {
        out++;
    }
    return out;
}

static int16_t run_external(void)
{
    const char *path = command.argv[0];
    const char *c = path;

    while (*c != '\0' && *c != '/') {
        c++;
    }
    if (*c == '\0') {
        (void)copy(copy(program_path, "/bin/"), path);
        path = program_path;
    }
    return program_run(path, command.argc, command.argv);
}

/*
 * リダイレクトを開く（AD-31）: 入力（<）を開いて FD 0 に置き、出力（>・>>）を開いて保留する。
 * 0 か、負のエラー番号を返す。入力を開けなければ、出力は開かない（要件 ERR-05）。
 */
static int16_t redirect_apply(void)
{
    k_fd_entry_t entry;
    int16_t      fd;

    if (command.input != 0) {
        fd = k_open(command.input, O_READ);
        if (fd < 0) {
            return fd;
        }
        (void)k_fd_take((uint16_t)fd, &entry); /* 開いたばかりの FD なので、誤りにならない */
        k_fd_put(0, &entry);
    }
    if (command.output != 0) {
        fd = k_open(command.output, O_WRITE | O_CREATE | (command.append != 0 ? O_APPEND : O_TRUNC));
        if (fd < 0) {
            return fd;
        }
        (void)k_fd_take((uint16_t)fd, &held_output);
    }
    return 0;
}

static void execute(void)
{
    int16_t status;

    k_fd_save();
    /* リダイレクトを開くのは、コマンドを探すより先（AD-31） */
    status = redirect_apply();
    if (status == 0) {
        k_fd_put(1, &held_output); /* 最後の段: 保留の出力があれば FD 1 に置く */
        status = builtin_run(&command);
        if (status == BUILTIN_NONE) {
            status = run_external();
        }
    }
    /* 終了コードは出さない（SH-06）。-EINTR は、^C を出したところが後始末も済ませた（SC-16） */
    if (status < 0 && status != -EINTR) {
        shell_error(command.argv[0], k_strerror(status));
    }
    command_cleanup();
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
