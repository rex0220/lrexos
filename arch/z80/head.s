; SPDX-License-Identifier: MIT
;
; 0 ページ（入口の表）、起動、再起動と停止、予期しない RST の捕捉。
; （docs/architecture.md の 2.2・3.1、AD-04。docs/bios.md の 3 章）
;
; メモリ: 0x0000–0x00FF 0 ページ、0x0100–0x9FFF アプリ、0xA000– OS のコードと定数、
; 0xF000– OS の変数、OS のスタックは 0xFFFF から下へ（docs/architecture.md の 2.1）。
;
; C の関数の呼び方は、SDCC 4.6.0 の既定（__sdcccall(1)）。呼ばれた側が保つのは IX だけ
; （docs/abi-z80.md の 2.2）。

	.module	head

	.globl	_kmain
	.globl	_kernel_unexpected_rst
	.globl	syscall_entry
	.globl	s__DATA
	.globl	s__HEAP
	.globl	s__INITIALIZER
	.globl	l__INITIALIZER
	.globl	s__INITIALIZED

KSTACK_TOP	= 0x0000		; 最初に積む 2 バイトは 0xFFFF・0xFFFE に入る

	;; ---- 0 ページ（決まった番地。OS のイメージに含める）----
	.area	_HEADER (ABS)
	.org	0x0000
	jp	boot			; 起動。reboot と RST 00h も、ここへ来る
	.org	0x0008
	jp	syscall_entry		; RST 08h: システムコール（syscall.s）
	.org	0x0010
	jp	unexpected_rst		; 予約
	.org	0x0018
	jp	unexpected_rst		; 予約
	.org	0x0020
	jp	unexpected_rst		; 予約
	.org	0x0028
	jp	unexpected_rst		; 予約
	.org	0x0030
	jp	unexpected_rst		; 予約
	.org	0x0038
	jp	unexpected_rst		; RST 38h（0xFF を実行したときなど）
	.org	0x0066
	retn				; NMI（使わない）

	;; ---- 領域の並び ----
	;; コードと定数（--code-loc から）、続けて変数（--data-loc から）。リンクの先頭のこのファイルが、
	;; 並びを決める。変数の側は _DATA から _HEAP の手前までを、起動のたびに 0 で埋める。
	.area	_CODE
	.area	_HOME
	.area	_INITIALIZER
	.area	_GSINIT
	.area	_GSFINAL
	.area	_DATA
	.area	_INITIALIZED
	.area	_BSEG
	.area	_BSS
	.area	_HEAP

	.area	_CODE

;; 起動。割り込みは使わない（禁止のまま）。
boot:
	di
	ld	sp, #KSTACK_TOP
	ld	hl, #s__HEAP		; 変数の領域（s__DATA から s__HEAP の手前まで）を 0 で埋める
	ld	de, #s__DATA
	or	a, a
	sbc	hl, de
	ld	b, h
	ld	c, l			; BC = 長さ
	ex	de, hl			; HL = s__DATA
1$:	ld	a, b
	or	a, c
	jr	z, 2$
	ld	(hl), #0x00
	inc	hl
	dec	bc
	jr	1$
2$:	ld	bc, #l__INITIALIZER	; 初期値つきの変数に、初期値を写す
	ld	a, b
	or	a, c
	jr	z, 3$
	ld	hl, #s__INITIALIZER
	ld	de, #s__INITIALIZED
	ldir
3$:	call	_kmain			; 戻らない
	jr	_bios_halt

;; void bios_reboot(void) — OS を起動し直す。戻らない。
;; Reset と同じ入口（0x0000）から入り直す（docs/bios.md の 3 章、docs/architecture.md の 3.1）。
_bios_reboot::
	jp	0x0000

;; void bios_halt(void) — CPU を止める。戻らない（戻すには Z80-Lens の Reset）。
_bios_halt::
	di
1$:	halt
	jr	1$

;; 予期しない RST（0x10〜0x38）。RST の命令の番地を表示して止まる（AD-04）。
;; スタックが壊れていることがあるので、戻り先を取り出したら、OS のスタックに置き直す。
unexpected_rst:
	di
	pop	hl			; 戻り先（RST の命令の、次の番地）
	dec	hl			; RST の命令の番地
	ld	sp, #KSTACK_TOP
	call	_kernel_unexpected_rst	; HL = 番地。表示する
	jr	_bios_halt
