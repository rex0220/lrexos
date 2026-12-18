/* SPDX-License-Identifier: MIT */
/*
 * 試作 1b: 起動と常駐シェル（組み込み: help・cd・pwd・echo・reboot。ほかは /bin を探して実行）。
 * リダイレクトは、シェルが FD 0・1 を差し替えてから、組み込みかプログラムを動かし、元に戻す。
 */
#include "kernel.h"

char cwd[PATH_MAX];
static char line[LINE_MAX];
static command_t command;

int16_t k_resolve(const char *path, char *out)
{
    return path_resolve(cwd, path, out);
}

static const char *const error_names[] = {
    "error", "error", "No such file or directory", "error", "Interrupted", "I/O error",
    "error", "error", "Not executable", "Bad file descriptor", "error", "error",
    "Out of memory", "error", "Bad address", "error", "error", "File exists",
    "error", "error", "Not a directory", "Is a directory", "Invalid argument", "error",
    "Too many open files", "error", "error", "error", "No space left", "error",
    "error", "error", "error", "error", "error", "error",
    "Name too long", "error", "Not supported", "Directory not empty",
};

void k_put_error(const char *what, int16_t error)
{
    uint16_t number = (uint16_t)(-error);
    tty_puts(what);
    tty_puts(": ");
    tty_puts(number < sizeof error_names / sizeof error_names[0] ? error_names[number] : "error");
    tty_puts("\n");
}

static const char help_text[] =
    "Built-in: help cd pwd echo reboot\n"
    "Programs: ls cat cp rm mkdir uname hello (in /bin)\n"
    "Redirect: < file, > file, >> file\n";

static void builtin_echo(void)
{
    uint8_t index;
    for (index = 1; index < command.argc; index++) {
        uint16_t length = k_strlen(command.argv[index]);
        if (index > 1) {
            k_write(1, (const uint8_t *)" ", 1);
        }
        k_write(1, (const uint8_t *)command.argv[index], length);
    }
    k_write(1, (const uint8_t *)"\n", 1);
}

static void builtin_cd(void)
{
    char resolved[PATH_MAX];
    fs_stat_t stat;
    int16_t result = k_resolve(command.argc > 1 ? command.argv[1] : "/", resolved);
    if (result == 0) {
        result = bios_fs_stat(resolved, &stat);
    }
    if (result == 0 && stat.type != 2) {
        result = -E_NOTDIR;
    }
    if (result < 0) {
        k_put_error("cd", result);
        return;
    }
    k_memcpy(cwd, resolved, k_strlen(resolved) + 1u);
}

/* 直前の外部プログラムの終了コード（試作: テストが記号の一覧から番地を引いて読む）。 */
int16_t k_last_status;

static void run_external(void)
{
    char path[PATH_MAX];
    int16_t result;
    const char *name = command.argv[0];
    uint8_t has_slash = 0;
    const char *p;
    for (p = name; *p != '\0'; p++) {
        if (*p == '/') {
            has_slash = 1;
        }
    }
    if (has_slash) {
        result = k_resolve(name, path);
    } else {
        /* /bin/<name> */
        uint16_t length = k_strlen(name);
        if (length + 6u > PATH_MAX) {
            result = -E_NAMETOOLONG;
        } else {
            k_memcpy(path, "/bin/", 5);
            k_memcpy(path + 5, name, length + 1u);
            result = 0;
        }
    }
    if (result == 0) {
        result = program_run(path, command.argc, command.argv);
    }
    k_last_status = result;
    if (result < 0) {
        k_put_error(name, result);
    }
}

/* FD を差し替える（index の FD を、開いた fd の中身にする）。元の中身を saved に控える。 */
static int16_t redirect(uint8_t index, const char *path, uint8_t mode, fd_t *saved)
{
    int16_t fd = k_open(path, mode);
    if (fd < 0) {
        return fd;
    }
    *saved = fd_table[index];
    fd_table[index] = fd_table[fd];
    fd_table[fd].kind = FD_FREE;
    return 0;
}

static void restore(uint8_t index, const fd_t *saved)
{
    k_close(index);
    fd_table[index] = *saved;
}

static void execute(void)
{
    fd_t saved_in;
    fd_t saved_out;
    uint8_t redirected_in = 0;
    uint8_t redirected_out = 0;
    int16_t result;
    const char *name = command.argv[0];

    if (command.input != 0) {
        result = redirect(0, command.input, O_READ, &saved_in);
        if (result < 0) {
            k_put_error(command.input, result);
            return;
        }
        redirected_in = 1;
    }
    if (command.output != 0) {
        uint8_t mode = O_WRITE | O_CREATE | (command.append ? O_APPEND : O_TRUNC);
        result = redirect(1, command.output, mode, &saved_out);
        if (result < 0) {
            k_put_error(command.output, result);
            if (redirected_in) {
                restore(0, &saved_in);
            }
            return;
        }
        redirected_out = 1;
    }

    if (k_strcmp(name, "help") == 0) {
        k_write(1, (const uint8_t *)help_text, sizeof help_text - 1u);
    } else if (k_strcmp(name, "echo") == 0) {
        builtin_echo();
    } else if (k_strcmp(name, "pwd") == 0) {
        k_write(1, (const uint8_t *)cwd, k_strlen(cwd));
        k_write(1, (const uint8_t *)"\n", 1);
    } else if (k_strcmp(name, "cd") == 0) {
        builtin_cd();
    } else if (k_strcmp(name, "reboot") == 0) {
        k_reboot();
    } else {
        run_external();
    }

    if (redirected_out) {
        restore(1, &saved_out);
    }
    if (redirected_in) {
        restore(0, &saved_in);
    }
}

void kmain(void)
{
    fd_init();
    cwd[0] = '/';
    cwd[1] = '\0';
    tty_puts("LrexOS proto\n");
    for (;;) {
        int16_t length;
        int16_t result;
        tty_puts("lrex:");
        tty_puts(cwd);
        tty_puts("$ ");
        length = tty_read_line(line, sizeof line);
        if (length <= 0) {
            continue;
        }
        line[length - 1] = '\0'; /* 改行を消す */
        result = parse_line(line, &command);
        if (result < 0) {
            k_put_error("sh", result);
            continue;
        }
        if (command.argc == 0) {
            continue;
        }
        execute();
    }
}
