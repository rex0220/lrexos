; SPDX-License-Identifier: MIT
;
; 関数のポインタを通した呼び出しで、SDCC が呼ぶ補助関数（docs/abi-z80.md の 7.1・7.2）。IY = 行き先。

	.module	sdcc_call_iy

	.area	_CODE

___sdcc_call_iy::
	jp	(iy)
