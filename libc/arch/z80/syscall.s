; SPDX-License-Identifier: MIT
;
; システムコールの入口（docs/abi-z80.md の 5 章、docs/syscall.md の 7.2・7.4）。
; int lrx_syscall(const lrx_sysargs_t *args): HL = 引数のブロック、戻り値は DE（AB-02）。
; アプリのスタックは、CALL と RST の戻り先の 4 バイトだけを使う（abi-z80.md の 5.2）。

	.module	lrx_syscall

	.area	_CODE

_lrx_syscall::
	rst	0x08
	ret
