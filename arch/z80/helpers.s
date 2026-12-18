; SPDX-License-Identifier: MIT
;
; --nostdlib でリンクするので、SDCC が出したコードが呼ぶ補助関数を、自前で用意する
; （docs/abi-z80.md の 7 章、AB-06）。SDCC のソースは写さず、レジスタの受け渡しの約束から書いた。
; 乗除算の補助関数は、OS のコードが実際に呼んだものだけを足す（今は 1 つも無い）。

	.module	helpers

	.area	_CODE

;; --opt-code-size の関数の入口（IX をフレームの基準にする）。HL を壊す。
___sdcc_enter_ix::
	pop	hl			; 戻り先
	push	ix			; 呼んだ側の IX を守る
	ld	ix, #0
	add	ix, sp
	jp	(hl)

;; 関数のポインタを通した呼び出し（IY = 行き先）。
___sdcc_call_iy::
	jp	(iy)

;; 構造体の代入。memcpy と同じ形: HL = 先、DE = 元、長さはスタック（呼ばれた側が取り除く）。
;; 戻り値 DE = 先。
___memcpy::
	pop	iy			; 戻り先
	pop	bc			; 長さ
	push	hl			; 戻り値にする「先」
	ex	de, hl			; HL = 元、DE = 先
	ld	a, b
	or	a, c
	jr	z, 1$
	ldir
1$:	pop	de
	jp	(iy)
