/* SPDX-License-Identifier: MIT */
/*
 * 常駐シェル: 入力の繰り返しと、コマンドの実行（docs/architecture.md の 3.2。要件 BOOT-03、SH-01〜SH-07）。
 *
 * 1 行は、段が 1 つでも 2 つ以上でも、pipeline_run を通る（AD-23）。リダイレクトは、最初の段の前に開き、入力を
 * FD 0 に置き、出力を保留して最後の段の前に FD 1 に置く（AD-31）。段と段の間は、/tmp の一時ファイルで渡す。
 * 外部コマンドは、要件 SH-04 の順に探して program_run で動かす（AD-28）。どの段の前後にも、
 * FD 0〜2 の控えと後始末（AD-06）を行う（控えは行の初めに 1 回）。
 * コマンドの出力は FD 1、エラーの文は FD 2 に書く。プロンプトは tty に直接書く（AD-26）。
 */
#include "shell.h"

#include <lrexos/bios.h>
#include <lrexos/errno.h>

/* 一時ファイルの番号が無いこと（AD-23） */
#define PIPE_NONE 0xFFu

static char            line[K_LINE_MAX + 1];
static shell_command_t command;
static char            program_path[5 + K_LINE_MAX + 1];      /* "/bin/" と名前と NUL（AD-28） */
static k_fd_entry_t    held_output;                           /* 保留の出力（AD-31）。空の項目は「無い」 */
static char            pipe_name[sizeof K_PIPE_PREFIX + 1];   /* 一時ファイルの名前（前置き・番号・NUL） */
static uint8_t         pipe_reading;                          /* 今の段が読む一時ファイルの番号か PIPE_NONE */
static uint8_t         pipe_writing;                          /* 今の段が書く一時ファイルの番号か PIPE_NONE */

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

/* in を out に NUL まで写し、写した NUL の位置を返す */
static char *copy(char *out, const char *in)
{
    while ((*out = *in++) != '\0') {
        out++;
    }
    return out;
}

/*
 * 1 つの段のコマンド（argv[0] から argc 個）を実行する。組み込みコマンド → 外部コマンド（要件 SH-04。AD-28）。
 * 外部コマンドは、名前に `/` があればそのパス、無ければ /bin/<名前>。正規化は、program_run が呼ぶ k_* が行う。
 * 0（組み込み）、終了コード（0〜255）、負のエラー番号のどれかを返す。
 */
static int16_t run_command(uint8_t argc, char *const argv[])
{
    const char *path = argv[0];
    const char *c = path;
    int16_t     status = builtin_run(argc, argv);

    if (status != BUILTIN_NONE) {
        return status;
    }
    while (*c != '\0' && *c != '/') {
        c++;
    }
    if (*c == '\0') {
        (void)copy(copy(program_path, "/bin/"), path);
        path = program_path;
    }
    return program_run(path, argc, argv);
}

/* 開いたばかりの fd の項目を、FD target に移す（AD-31）。開いたばかりなので、取り出しは誤りにならない。 */
static void place(int16_t fd, uint16_t target)
{
    k_fd_entry_t entry;

    (void)k_fd_take((uint16_t)fd, &entry);
    k_fd_put(target, &entry);
}

/*
 * リダイレクトを開く（AD-31）: 入力（<）を開いて FD 0 に置き、出力（>・>>）を開いて保留する。開けたら 1。
 * 開けなければ「<コマンド名>: <文>」を出して 0（< は最初の段、>・>> は最後の段の名前。AD-23）。
 * 入力を開けなければ、出力は開かない（要件 ERR-05）。
 */
static uint8_t redirect_apply(void)
{
    int16_t fd;

    if (command.input != 0) {
        fd = k_open(command.input, O_READ);
        if (fd < 0) {
            shell_error(command.argv[0], k_strerror(fd));
            return 0;
        }
        place(fd, 0);
    }
    if (command.output != 0) {
        fd = k_open(command.output, O_WRITE | O_CREATE | (command.append != 0 ? O_APPEND : O_TRUNC));
        if (fd < 0) {
            shell_error(command.argv[command.stage_start[command.stages - 1]], k_strerror(fd));
            return 0;
        }
        (void)k_fd_take((uint16_t)fd, &held_output);
    }
    return 1;
}

/* 番号 number の一時ファイルの名前を pipe_name に作って返す（K_PIPE_PREFIX と番号の 1 文字） */
static const char *pipe_path(uint8_t number)
{
    char *end = copy(pipe_name, K_PIPE_PREFIX);

    end[0] = (char)('0' + number);
    end[1] = '\0';
    return pipe_name;
}

/* 一時ファイルの誤り: 「lrex: pipe: <文>」（名前は出さない。AD-23） */
static void pipe_error(int16_t error)
{
    (void)shell_write(2, "lrex: ");
    shell_error("pipe", k_strerror(error));
}

/*
 * 一時ファイルを作る（AD-23）: k_stat が ENOENT を返す最小の番号を選び、書くために作る。作れたら、番号を
 * pipe_writing に覚えてカーネルに守らせ（SC-29）、FD を返す。k_stat のほかの誤りと、作るときの誤りは、その
 * 負のエラー番号。10 個の名前がすべてあれば -EEXIST。覚えるのは、ここだけ。
 */
static int16_t pipe_create(void)
{
    lrx_stat_t st;
    uint8_t    number;
    int16_t    result;

    for (number = 0; number < K_PIPE_COUNT; number++) {
        result = k_stat(pipe_path(number), &st);
        if (result == -ENOENT) {
            result = k_open(pipe_name, O_WRITE | O_CREATE | O_TRUNC);
            if (result >= 0) {
                pipe_writing = number;
                k_pipe_mark(number);
            }
            return result;
        }
        if (result < 0) {
            return result;
        }
    }
    return -EEXIST;
}

/*
 * *number の一時ファイルを消すのを試し、成否によらず忘れる（シェルの記録とカーネルの印。AD-23）。
 * 消せなければ、文を 1 回出す。番号が無ければ何もしない。忘れるのは、ここだけ。
 */
static void pipe_remove(uint8_t *number)
{
    int16_t result;

    if (*number == PIPE_NONE) {
        return;
    }
    result = k_unlink(pipe_path(*number));
    k_pipe_unmark(*number);
    *number = PIPE_NONE;
    if (result < 0) {
        pipe_error(result);
    }
}

/*
 * 段 stage の FD 0・1 を用意する（AD-23）: 前の段の一時ファイルを読むために開いて FD 0 に置き、最後の段でなければ
 * 一時ファイルを作って FD 1 に置く。最後の段なら、保留の出力を FD 1 に置く（無ければ何もしない）。
 * 0 か、負のエラー番号（一時ファイルの誤り）を返す。
 */
static int16_t stage_setup(uint8_t stage)
{
    int16_t fd;

    if (stage > 0) {
        fd = k_open(pipe_path(pipe_reading), O_READ);
        if (fd < 0) {
            return fd;
        }
        place(fd, 0);
    }
    if (stage + 1 < command.stages) {
        fd = pipe_create();
        if (fd < 0) {
            return fd;
        }
        place(fd, 1);
    } else {
        k_fd_put(1, &held_output);
    }
    return 0;
}

/*
 * 1 行を実行する（AD-23）。FD 0〜2 を控え → リダイレクトを開く → 段ごとに（FD を用意 → 実行 → 後始末 → 読み終えた
 * 一時ファイルを消す）→ 行の終わり（保留の出力を閉じ、残った一時ファイルを消す）。
 */
static void pipeline_run(void)
{
    uint8_t stage;
    int16_t status;

    pipe_reading = PIPE_NONE;
    pipe_writing = PIPE_NONE;
    k_fd_save();
    if (!redirect_apply()) {
        command_cleanup(); /* どの段も実行しない。開いた入力を閉じる */
    } else {
        for (stage = 0; stage < command.stages; stage++) {
            uint8_t start = command.stage_start[stage];
            uint8_t end = (uint8_t)(stage + 1 < command.stages ? command.stage_start[stage + 1] : command.argc);

            /* 段と段の間の Ctrl-C（3.6）: 受信を捨てて ^C を出し、残りの段を実行しない */
            if (stage > 0 && bios_console_break()) {
                tty_interrupt();
                break;
            }
            status = stage_setup(stage);
            if (status < 0) {
                pipe_error(status);
                command_cleanup(); /* その段と、後の段を実行しない */
                break;
            }
            status = run_command((uint8_t)(end - start), &command.argv[start]);
            /* 終了コードは出さない（SH-06）。-EINTR は、^C を出したところが後始末も済ませた（SC-16） */
            if (status < 0 && status != -EINTR) {
                shell_error(command.argv[start], k_strerror(status));
            }
            command_cleanup();
            pipe_remove(&pipe_reading); /* この段が読み終えた一時ファイル */
            if (status == -EINTR) {
                break; /* Ctrl-C で終わった段の後は、実行しない */
            }
            pipe_reading = pipe_writing; /* 次の段が読む */
            pipe_writing = PIPE_NONE;
        }
    }
    /* 行の終わり: 保留の出力が残っていれば閉じ、まだ消すのを試していない一時ファイルを消す */
    k_fd_drop(&held_output);
    pipe_remove(&pipe_reading);
    pipe_remove(&pipe_writing);
}

/* 段が 2 つ以上なら、左から見て最初の cd・reboot の段を断り、1 を返す（AD-24。要件 SH-07） */
static uint8_t pipeline_refused(void)
{
    uint8_t stage;

    if (command.stages < 2) {
        return 0;
    }
    for (stage = 0; stage < command.stages; stage++) {
        const char *name = command.argv[command.stage_start[stage]];
        if (k_streq(name, "cd") || k_streq(name, "reboot")) {
            (void)shell_write(2, "lrex: ");
            shell_error(name, "not allowed in a pipeline");
            return 1;
        }
    }
    return 0;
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
        if (command.argc != 0 && !pipeline_refused()) {
            pipeline_run();
        }
    }
}
