; SPDX-License-Identifier: MIT
;
; 試作 1b: 起動・ページ 0 のベクタ・システムコールの入口・プログラムの起動と終了・コンソール。
;
; メモリ（ABI v1 の案）: 0x0000–0x00FF ページ 0、0x0100–0x9FFF アプリ、0xA000– OS のコードと定数、
; 変数は --data-loc から、OS のスタックは 0xFFFF から下へ。
;
; C の呼び方は SDCC 4.6.0 の既定 __sdcccall(1)。呼ばれた側が守るのは IX だけ。

	.module	kproto_head

	.globl	_kmain
	.globl	_syscall_dispatch
	.globl	s__DATA
	.globl	l__DATA
	.globl	s__INITIALIZER
	.globl	l__INITIALIZER
	.globl	s__INITIALIZED

UART_DATA	= 0x00
UART_STATUS	= 0x01			; 読むとステータス、書くと制御
RX_READY	= 0x01
TX_READY	= 0x02
BREAK		= 0x04
CLEAR_BREAK	= 0x02
LED		= 0x10
DIP		= 0x11

KSTACK_TOP	= 0x0000		; 最初に積む 2 バイトは 0xFFFF・0xFFFE

	;; ページ 0（決まった番地）
	.area	_HEADER (ABS)
	.org	0x0000
	jp	boot			; 0x0000 起動（reboot も、ここへ飛ぶ）
	.org	0x0008
	jp	syscall_entry		; 0x0008 RST 08h: システムコール
	.org	0x0038
	jp	boot			; 0x0038 RST 38h / IM 1: v1.0 は割り込みを使わない（来たら起動し直す）
	.org	0x0066
	retn				; 0x0066 NMI: 何もしない

	;; 領域の並び（コードと定数、続けて変数）
	.area	_CODE
	.area	_HOME
	.area	_INITIALIZER
	.area	_GSINIT
	.area	_GSFINAL
	.area	_DATA
	.area	_INITIALIZED
	.area	_BSEG
	.area	_BSS
	.area	_HEAP

	.area	_CODE

boot:
	di
	ld	sp, #KSTACK_TOP
	ld	hl, #s__DATA		; 変数を 0 に
	ld	bc, #l__DATA
1$:	ld	a, b
	or	a, c
	jr	z, 2$
	ld	(hl), #0x00
	inc	hl
	dec	bc
	jr	1$
2$:	ld	bc, #l__INITIALIZER	; 初期値のある変数を写す
	ld	a, b
	or	a, c
	jr	z, 3$
	ld	hl, #s__INITIALIZER
	ld	de, #s__INITIALIZED
	ldir
3$:	xor	a, a
	ld	(kernel_sp), a
	ld	(kernel_sp + 1), a
	call	_kmain
	jr	boot

;; void k_reboot(void)
_k_reboot::
	jp	boot

;; システムコールの入口（RST 08h）。HL = 引数のブロック。戻り値は DE。
;; アプリのスタックから、止まっているシェルのフレームの下（kernel_sp）へ移って、C の振り分けを呼ぶ。
syscall_entry:
	ld	(user_sp), sp
	ld	a, (kernel_sp)
	ld	b, a
	ld	a, (kernel_sp + 1)
	or	a, b
	jr	z, 1$			; アプリが動いていない（あり得ない呼び出し）
	ld	sp, (kernel_sp)
	call	_syscall_dispatch
	ld	sp, (user_sp)
	ret
1$:	ld	de, #-38		; -E_NOSYS
	ld	sp, (user_sp)
	ret

;; int16_t program_start(const start_info_t *info) — HL = info。アプリが終わると、戻り値を返す。
_program_start::
	push	ix
	ld	(kernel_sp), sp
	push	hl
	pop	iy
	ld	l, 0 (iy)
	ld	h, 1 (iy)
	ld	(app_entry), hl
	ld	l, 2 (iy)
	ld	h, 3 (iy)
	ld	sp, hl			; アプリのスタック
	ld	hl, #main_returned	; main から RET で戻ったときの行き先
	push	hl
	ld	e, 6 (iy)
	ld	d, 7 (iy)		; DE = argv
	ld	l, 4 (iy)
	ld	h, 5 (iy)		; HL = argc（sdcccall(1) の main(int, char **) の受け取り方）
	ld	iy, (app_entry)
	jp	(iy)

main_returned:				; DE = main の戻り値
	ex	de, hl
;; void program_exit(int16_t status) — HL = status。止まっているシェルへ戻る。
_program_exit::
	ld	sp, (kernel_sp)
	ex	de, hl			; DE = program_start の戻り値
	xor	a, a
	pop	ix
	ld	(kernel_sp), a
	ld	(kernel_sp + 1), a
	ret

;; uint8_t con_getc(void)
_con_getc::
	in	a, (UART_STATUS)
	and	a, #RX_READY
	jr	z, _con_getc
_con_getc_end::
	in	a, (UART_DATA)
	ret

;; void con_putc(uint8_t c) — A = c
_con_putc::
	ld	b, a
1$:	in	a, (UART_STATUS)
	and	a, #TX_READY
	jr	z, 1$
	ld	a, b
	out	(UART_DATA), a
	ret

;; uint8_t con_break(void) — Break を受けていれば、印を消して 1
_con_break::
	in	a, (UART_STATUS)
	and	a, #BREAK
	ret	z
	ld	a, #CLEAR_BREAK
	out	(UART_STATUS), a
	ld	a, #1
	ret

;; void led_out(uint8_t value)
_led_out::
	out	(LED), a
	ret

;; uint8_t dip_in(void)
_dip_in::
	in	a, (DIP)
	ret

;; ---- --nostdlib のときに SDCC のコードが呼ぶ補助ルーチン（自前で書いたもの） ----

;; --opt-code-size の関数の入口（IX をフレームポインタに）。HL を壊す。
___sdcc_enter_ix::
	pop	hl
	push	ix
	ld	ix, #0
	add	ix, sp
	jp	(hl)

;; 関数ポインタの呼び出し（IY = 行き先）。
___sdcc_call_iy::
	jp	(iy)

;; 構造体の代入: void *__memcpy(void *dst, const void *src, size_t n)
;; HL = dst、DE = src、n はスタック（呼ばれた側が取り除く）。戻り値 DE = dst。
___memcpy::
	pop	iy			; 戻り先
	pop	bc			; n
	push	hl			; 戻り値にする dst
	ex	de, hl			; HL = src、DE = dst
	ld	a, b
	or	a, c
	jr	z, 1$
	ldir
1$:	pop	de
	jp	(iy)

	.area	_DATA
kernel_sp:	.ds	2		; アプリが動いているあいだの、シェルの側の SP（0 = 動いていない）
user_sp:	.ds	2
app_entry:	.ds	2
