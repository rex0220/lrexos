; SPDX-License-Identifier: MIT
;
; 符号なしの 16 ビットの余り __moduint（docs/abi-z80.md の 7.1・7.2）。HL ÷ DE → DE = 余り。
; __divuint は、余りを HL に残す。

	.module	moduint

	.area	_CODE

__moduint::
	call	__divuint
	ex	de, hl			; DE = 余り
	ret
