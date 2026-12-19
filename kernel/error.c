/* SPDX-License-Identifier: MIT */
/*
 * エラーの英語の文（docs/syscall.md の 5 章、SC-15。要件 ERR-03）。
 *
 * 文は include/lrexos/errtext.h の 1 か所に書いてあり、libc と共有する（docs/architecture.md の AD-08）。
 */
#include <lrexos/errtext.h>

#include "kernel.h"

typedef struct {
    uint8_t     number;
    const char *text;
} error_text_t;

#define ERROR_TEXT_ENTRY(name, text) {name, text},
static const error_text_t error_texts[] = {LREXOS_ERRTEXT_LIST(ERROR_TEXT_ENTRY)};
#undef ERROR_TEXT_ENTRY

#define ERROR_TEXT_COUNT ((uint8_t)(sizeof error_texts / sizeof error_texts[0]))

const char *k_strerror(int16_t error)
{
    /* 負の値でも正の値でも受ける。符号なしで反転するので、-32768 でもあふれない。 */
    uint16_t number = error < 0 ? (uint16_t)(0u - (uint16_t)error) : (uint16_t)error;
    uint8_t  index;
    for (index = 0; index < ERROR_TEXT_COUNT; index++) {
        if (error_texts[index].number == number) {
            return error_texts[index].text;
        }
    }
    return LREXOS_ERRTEXT_UNKNOWN;
}
