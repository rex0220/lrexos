; SPDX-License-Identifier: MIT
;
; アプリの入口（crt0。docs/abi-z80.md の 4.3、docs/executable-format.md の 6.1・6.2。要件 EXE-04、EXE-05）。
;
; リンクの先頭に置く（ライブラリには入れない。abi-z80.md の AB-08）。入口 _start が _CODE の先頭（0x0100）に来る。
; 入口では HL = argc、DE = argv、(SP) = OS へ戻る番地（abi-z80.md の 4.1）。
;   1. 初期値つきの変数があれば、HL と DE を積んで、初期値（_INITIALIZER）を実行中の置き場所（_INITIALIZED）へ
;      写し、HL と DE を戻す（executable-format.md の EF-05）。
;   2. main へ JP で飛ぶ。main の RET が、そのまま OS へ戻る（DE が終了コード。AB-04）。exit は呼ばない。
; _GSINIT のコードは実行しない（空でなければ lrx-builder が断る）。
; 下の .area の順が、領域の並びを決める（executable-format.md の 6.1 の表）。

	.module	crt0
	.globl	_main
	.globl	l__INITIALIZER
	.globl	s__INITIALIZER
	.globl	s__INITIALIZED

	.area	_CODE
_start::
	ld	bc, #l__INITIALIZER
	ld	a, b
	or	a, c
	jr	z, 1$
	push	hl			; argc
	push	de			; argv
	ld	hl, #s__INITIALIZER
	ld	de, #s__INITIALIZED
	ldir
	pop	de
	pop	hl
1$:	jp	_main

	.area	_HOME
	.area	_INITIALIZER
	.area	_GSINIT
	.area	_GSFINAL
	.area	_DATA
	.area	_INITIALIZED
	.area	_BSEG
	.area	_BSS
	.area	_HEAP
