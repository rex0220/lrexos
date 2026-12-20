/* SPDX-License-Identifier: MIT */
/*
 * シェルの行の解析（docs/architecture.md の 3.2「行の解析」、AD-18、AD-24。要件 SH-02、SH-03、SH-07、MEM-05）。
 *
 * 行を、その場で区切る。語は元の行より長くならない（引用符が消える分だけ短くなる）ので、
 * 読む位置より前へ書いていけば、別のバッファは要らない。
 *
 * 文字は「手に持った 1 文字」c で進める。c を取り出した場所は、もう書き換えてよい。
 * 語の終わりの NUL が、次の文字（`echo a>b` の `>`）の場所に重なっても、その文字は c にある。
 *
 * `|` は、前の段の出力と次の段の入力のリダイレクトとして数える（AD-24）。今の段の入力は、最初の段なら `<`、
 * 2 つ目からの段なら前の `|` がある。出力の `>` は、後ろに `|` が来れば、そこで 2 つ目の出力になる。
 */
#include "shell.h"

/* 今読んでいる語の行き先 */
#define WORD_ARGUMENT 0u
#define WORD_INPUT    1u
#define WORD_OUTPUT   2u

static uint8_t is_blank(char c)
{
    return c == ' ' || c == '\t';
}

/* 語を切る記号 */
static uint8_t is_symbol(char c)
{
    return c == '<' || c == '>' || c == '|';
}

uint8_t parse_line(char *line, shell_command_t *command)
{
    const char *read = line;
    char       *write = line;
    char        c;

    command->argc = 0;
    command->input = 0;
    command->output = 0;
    command->append = 0;
    command->stages = 1;
    command->stage_start[0] = 0;

    c = *read++;
    for (;;) {
        uint8_t kind = WORD_ARGUMENT;
        char   *word;

        while (is_blank(c)) {
            c = *read++;
        }
        if (c == '\0') {
            break;
        }

        /* 段の区切り（AD-24）: コマンドの無い段 → 2 つ目の出力（`>` の後の `|`）の順に調べる */
        if (c == '|') {
            if (command->argc == command->stage_start[command->stages - 1]) {
                return PARSE_MISSING_COMMAND;
            }
            if (command->output != 0) {
                return PARSE_TOO_MANY_REDIRECTIONS;
            }
            command->stage_start[command->stages++] = command->argc;
            c = *read++;
            continue;
        }

        /* 語の種類を決める。誤りは、確かになった位置で返す（左から読んで最初のもの）。 */
        if (c == '<') {
            if (command->input != 0 || command->stages > 1) {
                return PARSE_TOO_MANY_REDIRECTIONS; /* 2 つ目からの段の入力は、前の `|` */
            }
            kind = WORD_INPUT;
            c = *read++;
        } else if (c == '>') {
            if (command->output != 0) {
                return PARSE_TOO_MANY_REDIRECTIONS;
            }
            kind = WORD_OUTPUT;
            c = *read++;
            if (c == '>') {
                command->append = 1;
                c = *read++;
            }
        } else if (command->argc == K_ARG_MAX) {
            return PARSE_TOO_MANY_ARGUMENTS;
        }
        if (kind != WORD_ARGUMENT) {
            while (is_blank(c)) {
                c = *read++;
            }
            if (c == '\0' || is_symbol(c)) {
                return PARSE_MISSING_FILE_NAME;
            }
        }

        /* 1 語を読む。引用符は取り除き、中の文字はそのまま写す。 */
        word = write;
        while (c != '\0' && !is_blank(c) && !is_symbol(c)) {
            if (c == '"' || c == '\'') {
                char quote = c;
                for (;;) {
                    c = *read++;
                    if (c == '\0') {
                        return PARSE_UNTERMINATED_QUOTE;
                    }
                    if (c == quote) {
                        break;
                    }
                    *write++ = c;
                }
            } else {
                *write++ = c;
            }
            c = *read++;
        }
        *write++ = '\0';

        if (kind == WORD_INPUT) {
            command->input = word;
        } else if (kind == WORD_OUTPUT) {
            command->output = word;
        } else {
            command->argv[command->argc++] = word;
        }
    }

    command->argv[command->argc] = 0;
    /* 最後の段にコマンドが無い: 空の行（段が 1 つで、リダイレクトも無い）だけは誤りでない */
    if (command->argc == command->stage_start[command->stages - 1] &&
        (command->stages > 1 || command->input != 0 || command->output != 0)) {
        return PARSE_MISSING_COMMAND;
    }
    return PARSE_OK;
}

const char *parse_error_text(uint8_t error)
{
    switch (error) {
    case PARSE_TOO_MANY_ARGUMENTS:
        return "too many arguments";
    case PARSE_TOO_MANY_REDIRECTIONS:
        return "too many redirections";
    case PARSE_MISSING_FILE_NAME:
        return "missing file name";
    case PARSE_UNTERMINATED_QUOTE:
        return "unterminated quote";
    default:
        return "missing command";
    }
}
