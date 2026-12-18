/* SPDX-License-Identifier: MIT */
/*
 * 常駐シェル: 入力の繰り返し（docs/architecture.md の 3.2。要件 BOOT-03、SH-01）。
 *
 * Phase 1 Step 1: プロンプトを出して 1 行を受けるところまで。行の解析とコマンドの実行は、
 * 次の Step で足す（今は、受けた行を捨てて、次のプロンプトを出す）。
 */
#include "shell.h"

#include "../kernel/kernel.h"

static char line[K_LINE_MAX + 1];

void shell_run(void)
{
    for (;;) {
        /* カレントディレクトリは Phase 2 で足す。それまでは、いつも / とする。 */
        tty_puts("lrex:/$ ");
        /* Ctrl-C（負の値）のときも、行を捨てて、新しいプロンプトへ進む。 */
        (void)tty_read_line(line);
    }
}
