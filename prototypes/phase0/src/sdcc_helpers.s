; SPDX-License-Identifier: MIT
;
; Phase 0 の試作: --nostdlib のときに SDCC のコードが呼ぶ補助ルーチン（自前で置く）。
;
; ___sdcc_enter_ix: --opt-code-size のとき、関数の入口で IX をフレームポインタにするために呼ばれる。
; SDCC 4.6.0 の lib/src/z80n/crtenter.s と同じ動き（HL を壊す。コンパイラは、HL が空いているときだけ呼ぶ）。

	.module	sdcc_helpers

	.area	_CODE

___sdcc_enter_ix::
	pop	hl			; 戻り先
	push	ix			; 呼んだ側のフレームポインタを守る
	ld	ix, #0
	add	ix, sp
	jp	(hl)
