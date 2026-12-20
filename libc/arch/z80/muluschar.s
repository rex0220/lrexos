; SPDX-License-Identifier: MIT
;
; 8 ビットの掛け算 __muluschar（docs/abi-z80.md の 7.1・7.2。AB-06）。A = 左（符号なし）、L = 右（符号付き）。
; C の決まりのとおり、左を 0 で、右を符号で埋めて int に広げ、16 ビットの __mulint へ飛ぶ。
; 結果は DE の 16 ビットの全体（呼んだ側が E だけを使う場合にも合う。7.1）。

	.module	muluschar

	.area	_CODE

__muluschar::
	ld	e, l			; E = 右
	ld	l, a			; L = 左
	ld	h, #0			; HL = 左（0 で埋める）
	ld	a, e
	rlca
	sbc	a, a
	ld	d, a			; DE = 右（符号で埋める）
	jp	__mulint
