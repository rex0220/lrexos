; SPDX-License-Identifier: MIT
;
; 試作 1a / 1b: LRX のアプリの起動コード（0x0100 に置く。リンクの先頭に渡す）。
; カーネルは、HL = argc、DE = argv、SP = アプリのスタックで、ここへ飛ぶ（sdcccall(1) の
; main(int, char **) の受け取り方と同じなので、そのまま main を呼べる）。

	.module	lrx_crt0
	.globl	_main
	.globl	_exit

	.area	_CODE
_start::
	call	_main			; 戻り値は DE
	ex	de, hl			; exit(int16_t status) は HL で受け取る
	jp	_exit

	;; 領域の並び（コードと定数、続けて変数。変数は BSS として、カーネルが 0 にする）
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
;; int16_t lrx_syscall(lrx_sysargs_t *args) — HL = 引数のブロック、戻り値 DE。
_lrx_syscall::
	rst	0x08
	ret

___sdcc_enter_ix::
	pop	hl
	push	ix
	ld	ix, #0
	add	ix, sp
	jp	(hl)
