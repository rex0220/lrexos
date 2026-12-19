/* SPDX-License-Identifier: MIT */
/*
 * 常駐シェル（docs/architecture.md の 3.2。要件 SH-01〜SH-06）。
 */
#ifndef LREXOS_SHELL_H
#define LREXOS_SHELL_H

#include <stdint.h>

#include "../kernel/kernel.h"

/* ---- 行の解析（shell/parse.c。docs/architecture.md の AD-18）---- */

/* 解析した 1 行。文字列は、どれも元の行の中を指す。 */
typedef struct {
    uint8_t argc;                 /* 引数の数（コマンド名を含む。0 は空の行） */
    char   *argv[K_ARG_MAX + 1];  /* argv[argc] は NULL */
    char   *input;                /* `<` の名前。無ければ NULL */
    char   *output;               /* `>`・`>>` の名前。無ければ NULL */
    uint8_t append;               /* `>>` なら 1 */
} shell_command_t;

/* 行の誤り（エラー番号ではない） */
#define PARSE_OK                    0u
#define PARSE_TOO_MANY_ARGUMENTS    1u
#define PARSE_TOO_MANY_REDIRECTIONS 2u
#define PARSE_MISSING_FILE_NAME     3u
#define PARSE_UNTERMINATED_QUOTE    4u
#define PARSE_MISSING_COMMAND       5u

/*
 * NUL で終わる 1 行を、その場で区切る（line は書き換わる）。PARSE_OK か、行の誤りを返す。
 * 誤りのときの command の中身は、決まっていない。
 */
uint8_t parse_line(char *line, shell_command_t *command);
/* 行の誤りの英語の文。 */
const char *parse_error_text(uint8_t error);

/* ---- 組み込みコマンド（shell/builtins.c。要件 CMD-01）---- */

/* 最初の引数が組み込みコマンドなら、実行して 1 を返す。違えば、何もせずに 0 を返す。 */
uint8_t builtin_run(const shell_command_t *command);

/* ---- 入力の繰り返し（shell/shell.c）---- */

/* プロンプトを出し、行を受けて実行することを繰り返す。戻らない。 */
void shell_run(void);

#endif
