; SPDX-License-Identifier: MIT
;
; 8 ビットの余り __modsuchar（docs/abi-z80.md の 7.1・7.2。AB-06）。A = 左（符号付き）、L = 右（符号なし）。
; C の決まりのとおり、左を符号で、右を 0 で埋めて int に広げ、16 ビットの __modsint へ飛ぶ。
; 結果は DE の 16 ビットの全体（呼んだ側が E だけを使う場合にも合う。7.1）。

	.module	modsuchar

	.area	_CODE

__modsuchar::
	ld	e, l			; E = 右
	ld	d, #0			; DE = 右（0 で埋める）
	ld	l, a			; L = 左
	rlca
	sbc	a, a
	ld	h, a			; HL = 左（符号で埋める）
	jp	__modsint
