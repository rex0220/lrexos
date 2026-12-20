; SPDX-License-Identifier: MIT
;
; 符号なしの 16 ビットの割り算 __divuint（docs/abi-z80.md の 7.1・7.2。AB-06）。HL ÷ DE → DE = 商。
; 余りを HL に残すので、余り（__moduint）と符号付きの割り算（lrx_sdiv.s）も、これを本体に使う。
;
; 被除数を AC に置いて左へずらし、上から 1 ビットずつ余り（HL）へ移す。余りから除数を引けたら、
; 空いた C の下のビットに商の 1 を入れる。16 回で AC が商、HL が余りになる。
; 余りは、それまでに読んだ被除数の上のビットの値を超えないので、2 倍して次のビットを足しても 16 ビットに収まる
; （17 ビット目は出ず、adc の後の CY は 0）。0 で割ると、商は 0xFFFF になり、止まらずに戻る（結果は約束しない。7.2）。
; AF・BC・DE・HL を壊す（DE は戻り値）。

	.module	divuint

	.area	_CODE

__divuint::
	ld	a, h
	ld	c, l			; AC = 被除数（左へずらすと、空いた下に商が入る）
	ld	hl, #0			; HL = 余り
	ld	b, #16
1$:	sla	c
	rla				; 被除数の上のビット → CY
	adc	hl, hl			; 余り = 余り × 2 + そのビット（CY は 0 になる）
	sbc	hl, de
	jr	nc, 2$			; 引けた
	add	hl, de			; 引けない: 戻す（商のビットは 0）
	djnz	1$
	jr	3$
2$:	inc	c			; 商のビットは 1
	djnz	1$
3$:	ld	e, c
	ld	d, a			; DE = 商
	ret
