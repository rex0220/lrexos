/* SPDX-License-Identifier: MIT */
/*
 * 試作 1b: シェルの行の解析（その場で区切る）。
 * 空白で区切る。"…" と '…' の中は 1 つの語（引用符は取り除く）。`<` `>` `>>` はリダイレクト
 * （語の始めでだけ働く。引用符の中では、ただの文字）。
 */
#include "kproto.h"

static uint8_t is_space(char c)
{
    return c == ' ' || c == '\t';
}

/* line の at から 1 語を読み、語の始めを返す（語は NUL で終わる）。無ければ 0。 */
static char *next_word(char **cursor, int16_t *error)
{
    char *read = *cursor;
    char *write;
    char *word;
    while (is_space(*read)) {
        read++;
    }
    if (*read == '\0') {
        *cursor = read;
        return 0;
    }
    word = read;
    write = read;
    while (*read != '\0' && !is_space(*read)) {
        if (*read == '"' || *read == '\'') {
            char quote = *read++;
            while (*read != quote) {
                if (*read == '\0') {
                    *error = -E_INVAL; /* 閉じていない引用符 */
                    return 0;
                }
                *write++ = *read++;
            }
            read++;
        } else if (*read == '<' || *read == '>') {
            break; /* 語のすぐ後ろのリダイレクト（echo a>b） */
        } else {
            *write++ = *read++;
        }
    }
    if (*read != '\0' && is_space(*read)) {
        read++;
    }
    /* 書く場所が読む場所に追いついていないときも、語の終わりに NUL を置く */
    {
        char next = *read;
        *write = '\0';
        if (write == read) {
            *read = next;
        }
    }
    *cursor = read;
    return word;
}

int16_t parse_line(char *line, command_t *cmd)
{
    char *cursor = line;
    int16_t error = 0;
    cmd->argc = 0;
    cmd->input = 0;
    cmd->output = 0;
    cmd->append = 0;
    for (;;) {
        char *word;
        while (is_space(*cursor)) {
            cursor++;
        }
        if (*cursor == '<' || *cursor == '>') {
            uint8_t is_input = (uint8_t)(*cursor == '<');
            uint8_t append = 0;
            *cursor++ = '\0';
            if (!is_input && *cursor == '>') {
                append = 1;
                *cursor++ = '\0';
            }
            word = next_word(&cursor, &error);
            if (word == 0 || word[0] == '\0') {
                return error != 0 ? error : -E_INVAL; /* 行き先が無い */
            }
            if (is_input) {
                cmd->input = word;
            } else {
                cmd->output = word;
                cmd->append = append;
            }
            continue;
        }
        word = next_word(&cursor, &error);
        if (error != 0) {
            return error;
        }
        if (word == 0) {
            break;
        }
        if (cmd->argc == ARG_MAX) {
            return -E_INVAL;
        }
        cmd->argv[cmd->argc++] = word;
    }
    cmd->argv[cmd->argc] = 0;
    return 0;
}
