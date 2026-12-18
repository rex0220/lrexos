/* SPDX-License-Identifier: MIT */
/*
 * 常駐シェル（docs/architecture.md の 3.2。要件 SH-01〜SH-06）。
 */
#ifndef LREXOS_SHELL_H
#define LREXOS_SHELL_H

/* プロンプトを出し、行を受けて実行することを繰り返す。戻らない。 */
void shell_run(void);

#endif
