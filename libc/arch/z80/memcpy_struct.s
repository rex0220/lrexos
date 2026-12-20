; SPDX-License-Identifier: MIT
;
; 構造体の代入で SDCC が呼ぶ ___memcpy（docs/abi-z80.md の 7.1・7.2）。C の memcpy（libc/src/memcpy.c）とは別に持つ
; （docs/syscall.md の SC-30）。memcpy と同じ形: HL = 先、DE = 元、長さはスタック（呼ばれた側が取り除く）。
; 戻り値 DE = 先。

	.module	memcpy_struct

	.area	_CODE

___memcpy::
	pop	iy			; 戻り先
	pop	bc			; 長さ
	push	hl			; 戻り値にする「先」
	ex	de, hl			; HL = 元、DE = 先
	ld	a, b
	or	a, c
	jr	z, 1$
	ldir
1$:	pop	de
	jp	(iy)
