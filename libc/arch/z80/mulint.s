; SPDX-License-Identifier: MIT
;
; 16 ビットの掛け算 __mulint（docs/abi-z80.md の 7.1・7.2。AB-06）。HL × DE → DE（積の下位 16 ビット）。
; 符号の有無によらず、下位 16 ビットは同じ。8 ビットの掛け算の入口（mul*char.s）も、ここへ飛ぶ。
; 右（DE）を上のビットから 1 つずつ取り出し、積を 2 倍して、ビットが 1 なら左を足す。AF・BC・DE・HL を壊す。

	.module	mulint

	.area	_CODE

__mulint::
	ld	b, h
	ld	c, l			; BC = 左
	ld	hl, #0			; HL = 積
	ld	a, #16
1$:	add	hl, hl			; 積 × 2
	sla	e
	rl	d			; 右の上のビット → CY
	jr	nc, 2$
	add	hl, bc
2$:	dec	a
	jr	nz, 1$
	ex	de, hl			; DE = 積
	ret
