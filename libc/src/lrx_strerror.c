/* SPDX-License-Identifier: MIT */
/*
 * lrx_strerror（docs/syscall.md の 5 章・7.2。SC-15）。
 *
 * 文は include/lrexos/errtext.h の 1 か所に書いてあり、カーネル（kernel/error.c）と共有する
 * （docs/architecture.md の AD-08）。error は負の値でも正の値でもよい。表に無ければ "Unknown error"。
 */
#include <lrexos.h>
#include <lrexos/errtext.h>

typedef struct {
    uint8_t     number;
    const char *text;
} error_text_t;

#define ERROR_TEXT_ENTRY(name, text) {name, text},
static const error_text_t error_texts[] = {LREXOS_ERRTEXT_LIST(ERROR_TEXT_ENTRY)};
#undef ERROR_TEXT_ENTRY

#define ERROR_TEXT_COUNT (sizeof error_texts / sizeof error_texts[0])

const char *lrx_strerror(int error)
{
    /* 符号なしで反転するので、いちばん小さい負の値でもあふれない */
    unsigned int number = error < 0 ? 0u - (unsigned int)error : (unsigned int)error;
    size_t       index;
    for (index = 0; index < ERROR_TEXT_COUNT; index++) {
        if (error_texts[index].number == number) {
            return error_texts[index].text;
        }
    }
    return LREXOS_ERRTEXT_UNKNOWN;
}
