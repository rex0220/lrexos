; SPDX-License-Identifier: MIT
;
; 符号付きの 16 ビットの余り __modsint（docs/abi-z80.md の 7.1・7.2）。HL ÷ DE → DE = 余り。
; C99 のとおり、余りの符号は左（被除数）と同じ: 絶対値どうしの余りに、左が負なら符号を付ける。
; 0 で割っても、止まらずに戻る。

	.module	modsint

	.area	_CODE

__modsint::
	ld	a, h
	or	a, a			; S = 左の符号
	push	af
	call	__lrx_sdiv		; HL = 余りの絶対値
	ex	de, hl
	pop	af
	ret	p
	xor	a, a			; DE = −DE
	sub	a, e
	ld	e, a
	sbc	a, a
	sub	a, d
	ld	d, a
	ret
