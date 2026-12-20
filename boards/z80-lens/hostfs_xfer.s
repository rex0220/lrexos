; SPDX-License-Identifier: MIT
;
; HostFS の DATA のポートとメモリの間の転送（docs/bios.md の 6.5・7 章。docs/hostfs-protocol.md の 6.2）。
; BIOS の中だけで使う（boards/z80-lens/hostfs.c が宣言する。bios.h には宣言しない）。
;
; C から呼ぶ（SDCC 4.6.0 の既定 __sdcccall(1)）: 1 つ目の引数（番地）は HL、2 つ目（長さ）は DE。
; 呼ばれた側が保つのは IX だけ（docs/abi-z80.md の 2.2）。この 2 つは IX を使わない。
;
; 1 回の長さは 0〜256。256 は B = 0（INIR / OTIR が 256 回くり返す）。0 では実行しない
; （B = 0 のまま実行すると、256 バイトを運んでしまう）。256 を超える分は、hostfs.c がコマンドごとに分ける。
; ポートは C（0x42）だけで選ばれる（くり返しの途中で B が減っても変わらない。docs/hostfs-protocol.md の 2 章）。

	.module	hostfs_xfer

HOSTFS_DATA	= 0x42

	.area	_CODE

;; void hostfs_data_in(uint8_t *buf, uint16_t len) — DATA から len バイト（0〜256）を buf へ読む。
_hostfs_data_in::
	ld	a, d
	or	a, e
	ret	z			; 長さ 0: 何もしない
	ld	b, e			; 256 は E = 0 → B = 0
	ld	c, #HOSTFS_DATA
	inir
	ret

;; void hostfs_data_out(const uint8_t *buf, uint16_t len) — buf から len バイト（0〜256）を DATA へ書く。
_hostfs_data_out::
	ld	a, d
	or	a, e
	ret	z
	ld	b, e
	ld	c, #HOSTFS_DATA
	otir
	ret
