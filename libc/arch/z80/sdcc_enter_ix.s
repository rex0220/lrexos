; SPDX-License-Identifier: MIT
;
; --opt-code-size の関数の入口で、SDCC が呼ぶ補助関数（docs/abi-z80.md の 7.1・7.2）。
; SDCC のソースは写さず、レジスタの受け渡しの約束から書いた。IX をフレームの基準にする。HL を壊す。

	.module	sdcc_enter_ix

	.area	_CODE

___sdcc_enter_ix::
	pop	hl			; 戻り先
	push	ix			; 呼んだ側の IX を守る
	ld	ix, #0
	add	ix, sp
	jp	(hl)
