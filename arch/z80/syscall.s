; SPDX-License-Identifier: MIT
;
; システムコールの入口（RST 08h）と、アプリの始まりと終わり。アプリの領域の記号。
; （docs/abi-z80.md の 5・6 章、docs/architecture.md の 3.3〜3.5、AD-27）
;
; C の関数の呼び方は、SDCC 4.6.0 の既定（__sdcccall(1)）。呼ばれた側が保つのは IX だけ
; （docs/abi-z80.md の 2.2）。
;
; kernel_sp が 0 でないことを「アプリが動いている」の印にする。kernel_sp は OS のスタック（0xFC00〜）の中を
; 指すので、動いている間に 0 になることは無い。変数の領域は起動のたびに 0 で埋まる（head.s）ので、起動の後は 0。

	.module	syscall

	.globl	_syscall_dispatch

ENOSYS		= 38			; include/lrexos/errno.h と同じ値（アセンブラは C のヘッダを読めない。テストで確かめる）

;; アプリの領域（0x0100〜0x9FFF）。共通の部分は、アプリのメモリを、この記号の配列として触る（AD-27）。
;; 変数の領域は取らない。
_app_area	== 0x0100

	.area	_DATA

;; アプリの実行中、program_start を呼んだところの SP（積んだ IX の場所）。0 はアプリが動いていない印
_kernel_sp::
	.ds	2
;; システムコールの間の、アプリの SP
_user_sp::
	.ds	2

	.area	_CODE

;; RST 08h（0x0008 から飛ぶ）。HL = 引数のブロックの番地。戻ると DE = 結果。IX と SP を保つ。
;; アプリのスタックは、RST の戻り先の 2 バイトだけを使う。処理は OS のスタック（kernel_sp から下）で動く。
syscall_entry::
	ld	(_user_sp), sp
	ld	de, (_kernel_sp)
	ld	a, d
	or	a, e
	jr	z, 1$			; アプリが動いていない: 何もせずに ENOSYS
	ex	de, hl
	ld	sp, hl			; OS のスタックへ
	ex	de, hl			; HL = ブロックの番地（syscall_dispatch の 1 番目の引数）
	call	_syscall_dispatch	; DE = 結果。C の関数なので IX を保つ
	ld	sp, (_user_sp)
	ret
1$:	ld	de, #-ENOSYS
	ret

;; int16_t program_start(const program_info_t *info) — HL = info（入口・初めの SP・argc・argv。2 バイトずつ）。
;; アプリが終わると、program_exit に渡された値を DE で返す。
_program_start::
	push	ix			; 呼んだ C のコードの IX（アプリが壊しても、program_exit が戻す）
	ld	(_kernel_sp), sp
	push	hl
	pop	ix			; IX = info
	ld	l, 0 (ix)
	ld	h, 1 (ix)
	push	hl
	pop	iy			; IY = 入口（まだ OS のスタック。kernel_sp より下を一時に使う）
	ld	c, 4 (ix)
	ld	b, 5 (ix)		; BC = argc
	ld	e, 6 (ix)
	ld	d, 7 (ix)		; DE = argv
	ld	l, 2 (ix)
	ld	h, 3 (ix)
	ld	sp, hl			; アプリの初めの SP
	ld	hl, #main_returned
	push	hl			; OS へ戻る番地（入口から RET で終われる。AB-04）
	ld	h, b
	ld	l, c			; HL = argc
	jp	(iy)			; 割り込みは禁止のまま

;; 入口から RET で戻った（DE = main の戻り値）。下位 8 ビットを終了コードにして、program_exit と同じ道へ。
;; システムコールではないので、Break を確かめない（docs/syscall.md の 6 章）。
;; グローバルにするのは、.noi に出して、テストが積まれた戻り先を確かめるため（docs/abi-z80.md の 6 章）。
main_returned::
	ld	d, #0
	ex	de, hl			; HL = 終了コード

;; void program_exit(int16_t status) — HL = 終了の値（0〜255 の終了コードか、負のエラー番号）。戻らない。
;; OS のスタックを program_start の時に戻し、IX を戻して、program_start を呼んだところへ status を返す。
_program_exit::
	ex	de, hl			; DE = 戻り値
	ld	sp, (_kernel_sp)
	pop	ix
	ld	hl, #0
	ld	(_kernel_sp), hl	; アプリが動いていない印
	ret
