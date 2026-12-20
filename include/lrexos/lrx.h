/* SPDX-License-Identifier: MIT */
/*
 * 実行形式 LRX のヘッダ（docs/executable-format.md の 2 章・3 章・7 章。要件 EXE-02）。
 *
 * 形式の版 1。ヘッダは 32 バイトで、複数バイトの値はリトルエンディアン。構造体は置かない（読む側は、
 * LRX_OFF_* の位置から 1 バイトずつ読む。docs/architecture.md の AD-27 と同じ考え方）。
 * 値は、tools/lrx-builder.ts と、Z80 の実行テストの LRX の道具（tests/z80/lrx.ts）が、同じものを使う。
 */
#ifndef LREXOS_LRX_H
#define LREXOS_LRX_H

#define LRX_HEADER_SIZE 32u

/* ---- ヘッダの位置（2.2）---- */
#define LRX_OFF_MAGIC      0u  /* 4 バイト */
#define LRX_OFF_FORMAT     4u
#define LRX_OFF_ARCH       5u
#define LRX_OFF_ABI        6u
#define LRX_OFF_RESERVED0  7u
#define LRX_OFF_LOAD       8u  /* 2 バイト。以下も 2 バイト */
#define LRX_OFF_ENTRY      10u
#define LRX_OFF_IMAGE_SIZE 12u
#define LRX_OFF_BSS_SIZE   14u
#define LRX_OFF_STACK_SIZE 16u
#define LRX_OFF_RESERVED   18u /* 14 バイト。すべて 0 */

/* ---- 値（形式の版 1）---- */
#define LRX_MAGIC_0  0x4Cu /* 'L' */
#define LRX_MAGIC_1  0x52u /* 'R' */
#define LRX_MAGIC_2  0x58u /* 'X' */
#define LRX_MAGIC_3  0x1Au
#define LRX_FORMAT   1u
#define LRX_ARCH_Z80 1u
#define LRX_ABI      1u

#define LRX_LOAD          0x0100u /* 読み込む番地（ABI v1 では、これだけ。EF-04） */
#define LRX_LIMIT         0x9F00u /* load + image_size + bss_size + stack_size の上限（3 章） */
#define LRX_STACK_MIN     64u     /* stack_size の下限（EF-06） */
#define LRX_STACK_DEFAULT 1024u   /* lrx-builder の既定の stack_size（EF-06） */

#endif
