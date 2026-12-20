/* SPDX-License-Identifier: MIT */
/*
 * 常駐シェル（docs/architecture.md の 3.2。要件 SH-01〜SH-06）。
 */
#ifndef LREXOS_SHELL_H
#define LREXOS_SHELL_H

#include <stdint.h>

#include "../kernel/kernel.h"

/* ---- 行の解析（shell/parse.c。docs/architecture.md の AD-18）---- */

/*
 * 解析した 1 行。文字列は、どれも元の行の中を指す。
 * 引数の配列は、すべての段で 1 つ（段の境に NULL を置かない。AD-24）。段 i の引数は、argv[stage_start[i]] から、
 * 次の段の始まり（最後の段は argc）の前まで。
 */
typedef struct {
    uint8_t argc;                        /* 引数の数（すべての段の合計。0 は空の行） */
    char   *argv[K_ARG_MAX + 1];         /* argv[argc] は NULL */
    char   *input;                       /* `<` の名前（最初の段）。無ければ NULL */
    char   *output;                      /* `>`・`>>` の名前（最後の段）。無ければ NULL */
    uint8_t append;                      /* `>>` なら 1 */
    uint8_t stages;                      /* 段の数（1 以上。空の行も 1） */
    uint8_t stage_start[K_ARG_MAX + 1];  /* 各段の始まり。16 段の後の `|` も、誤りを出すまで書ける大きさ */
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

/* builtin_run の、組み込みコマンドでないときの値（0 と負のエラー番号と重ならない） */
#define BUILTIN_NONE 1
/*
 * argv[0] が組み込みコマンドなら、argc 個の引数で実行して、0（成功）か負のエラー番号を返す（文は出さない）。
 * 違えば、何もせずに BUILTIN_NONE を返す。argv[argc] が NULL とは限らない（パイプの段。AD-24）。
 */
int16_t builtin_run(uint8_t argc, char *const argv[]);

/* ---- 出力と入力の繰り返し（shell/shell.c。docs/architecture.md の AD-26）---- */

/* NUL で終わる文字列を、FD に全部書く（短く書けたら残りを書く）。0 か、負のエラー番号を返す。 */
int16_t shell_write(uint16_t fd, const char *s);
/* 「<name>: <text>」と改行を FD 2 に書く（要件 SH-05）。FD 2 への書き込みの誤りは、出す場所が無いので見ない。 */
void    shell_error(const char *name, const char *text);
/* プロンプトを出し、行を受けて実行することを繰り返す。戻らない。 */
void    shell_run(void);

#endif
