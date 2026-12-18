; SPDX-License-Identifier: MIT
;
; Phase 0 の試作 1c: HostFS の DATA ポートとメモリの間のブロック転送（BIOS が持つルーチンの案）。
;
; C から呼ぶ（SDCC 4.6.0 の既定 __sdcccall(1)）: 1 つ目の 16bit 引数は HL、2 つ目は DE。
; IX だけを守る（ほかは壊してよい）。
;
; 256 バイトずつ INIR / OTIR で動かす。B = 0 は 256 回。長さ 0 では、転送の命令を実行しない。
; ポート番号は C（0x42）。INIR / OTIR の途中で B が減っても、Z80-Lens はポートを C だけで選ぶ。

	.module	hostfs_xfer

HOSTFS_DATA	= 0x42

	.area	_CODE

;; void hostfs_data_in(uint8_t *buf, uint16_t len) — DATA から len バイトを buf へ。
_hostfs_data_in::
	ld	c, #HOSTFS_DATA
	ld	a, e			; 端数（len の下位）を先に
	or	a, a
	jr	z, 1$
	ld	b, a
	inir
1$:	ld	a, d			; 続けて 256 バイトの塊を、len の上位の数だけ
	or	a, a
	ret	z
2$:	ld	b, #0
	inir
	dec	d
	jr	nz, 2$
	ret

;; void hostfs_data_out(const uint8_t *buf, uint16_t len) — buf から len バイトを DATA へ。
_hostfs_data_out::
	ld	c, #HOSTFS_DATA
	ld	a, e
	or	a, a
	jr	z, 1$
	ld	b, a
	otir
1$:	ld	a, d
	or	a, a
	ret	z
2$:	ld	b, #0
	otir
	dec	d
	jr	nz, 2$
	ret
