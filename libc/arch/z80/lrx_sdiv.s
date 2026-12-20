; SPDX-License-Identifier: MIT
;
; 符号付きの割り算と余り（__divsint・__modsint）が使う部分（docs/abi-z80.md の 7.2）。
; HL と DE を、それぞれの絶対値にして（符号なしの値として）__divuint で割る。
; 戻ると DE = 商の絶対値、HL = 余りの絶対値。符号は、呼んだ側が付ける。
; −32768 の絶対値は、符号なしの 32768 になる。AF・BC・DE・HL を壊す。

	.module	lrx_sdiv

	.area	_CODE

__lrx_sdiv::
	bit	7, h
	jr	z, 1$
	xor	a, a			; HL = −HL
	sub	a, l
	ld	l, a
	sbc	a, a
	sub	a, h
	ld	h, a
1$:	bit	7, d
	jp	z, __divuint
	xor	a, a			; DE = −DE
	sub	a, e
	ld	e, a
	sbc	a, a
	sub	a, d
	ld	d, a
	jp	__divuint
