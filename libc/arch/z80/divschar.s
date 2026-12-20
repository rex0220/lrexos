; SPDX-License-Identifier: MIT
;
; 8 ビットの割り算 __divschar（docs/abi-z80.md の 7.1・7.2。AB-06）。A = 左（符号付き）、L = 右（符号付き）。
; C の決まりのとおり、左を符号で、右を符号で埋めて int に広げ、16 ビットの __divsint へ飛ぶ。
; 結果は DE の 16 ビットの全体（呼んだ側が E だけを使う場合にも合う。7.1）。

	.module	divschar

	.area	_CODE

__divschar::
	ld	e, l			; E = 右
	ld	l, a			; L = 左
	rlca
	sbc	a, a
	ld	h, a			; HL = 左（符号で埋める）
	ld	a, e
	rlca
	sbc	a, a
	ld	d, a			; DE = 右（符号で埋める）
	jp	__divsint
