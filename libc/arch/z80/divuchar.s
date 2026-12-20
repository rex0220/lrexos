; SPDX-License-Identifier: MIT
;
; 8 ビットの割り算 __divuchar（docs/abi-z80.md の 7.1・7.2。AB-06）。A = 左（符号なし）、L = 右（符号なし）。
; C の決まりのとおり、左を 0 で、右を 0 で埋めて int に広げ、16 ビットの __divuint へ飛ぶ。
; 結果は DE の 16 ビットの全体（呼んだ側が E だけを使う場合にも合う。7.1）。

	.module	divuchar

	.area	_CODE

__divuchar::
	ld	e, l			; E = 右
	ld	d, #0			; DE = 右（0 で埋める）
	ld	l, a
	ld	h, d			; HL = 左（0 で埋める）
	jp	__divuint
