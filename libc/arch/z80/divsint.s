; SPDX-License-Identifier: MIT
;
; 符号付きの 16 ビットの割り算 __divsint（docs/abi-z80.md の 7.1・7.2）。HL ÷ DE → DE = 商。
; C99 のとおり 0 の方へ切り捨てる: 絶対値どうしで割り、左と右の符号が違えば、商の符号を変える。
; −32768 ÷ −1 は −32768 になる（C では決まっていない）。0 で割っても、止まらずに戻る。

	.module	divsint

	.area	_CODE

__divsint::
	ld	a, h
	xor	a, d			; S = 商の符号（左と右の符号が違えば 1）
	push	af
	call	__lrx_sdiv		; DE = 商の絶対値
	pop	af
	ret	p
	xor	a, a			; DE = −DE
	sub	a, e
	ld	e, a
	sbc	a, a
	sub	a, d
	ld	d, a
	ret
