/* SPDX-License-Identifier: MIT */
/*
 * ホストのテスト用の BIOS（docs/bios.md の 8 章。要件 BSP-04、TST-01）。
 *
 * 共通の部分をホストの C コンパイラでテストするときに、Z80-Lens 用の BIOS の代わりにリンクする。
 * コンソールは、用意した入力を順に渡し、出力を記録する。
 */
#ifndef LREXOS_HOST_BIOS_TEST_H
#define LREXOS_HOST_BIOS_TEST_H

#include <setjmp.h>
#include <stddef.h>
#include <stdint.h>

/* テストごとに、最初に呼ぶ。入力・出力・記録を空にする。 */
void bios_test_reset(void);

/*
 * コンソールに届く入力を、届く順に足す。1 回に足した分が、まとめて届く「ひとかたまり」になる。
 * かたまりは、OS が受信の文字を読み切って、次に「読める文字があるか」を尋ねたときに届く。
 */
void bios_test_input(const char *bytes, size_t length);
/* NUL で終わる文字列を足す。 */
void bios_test_type(const char *text);
/*
 * Break（Ctrl-C）を足す。フラグが立ち、with_character が 0 でなければ、文字 0x03 も受信に入る。
 * 直前に足したかたまりと一緒に届けたいときは、bios_test_input_with_break を使う。
 */
void bios_test_break(int with_character);
/* 文字の並びと Break が、同時に届く（先に打った文字が、読まれないうちに Ctrl-C）。 */
void bios_test_input_with_break(const char *bytes, size_t length);
/*
 * Break のフラグを、今すぐ立てる（受信と、まだ届けていないかたまりは、そのまま）。アプリの代わりの関数の中から、
 * 段の最中の Ctrl-C を起こすのに使う（パイプの段と段の間。docs/architecture.md の AD-23）。
 */
void bios_test_break_now(void);

/* OS がコンソールへ出したバイト（そのまま）と、その長さ。 */
const unsigned char *bios_test_output(void);
size_t bios_test_output_length(void);
/* 出力の記録を空にする。 */
void bios_test_clear_output(void);

/* まだ届けていない入力のかたまりの数と、届いたが読まれていない文字の数。 */
size_t bios_test_pending_chunks(void);
size_t bios_test_unread(void);
/* bios_console_cancel が呼ばれた回数。 */
int bios_test_cancel_count(void);
/* Break のフラグが立っているか。 */
int bios_test_break_flag(void);

/* bios_led_write で最後に書かれた値（まだ書かれていなければ 0）と、書かれた回数。 */
uint8_t bios_test_led(void);
int bios_test_led_writes(void);
/* bios_dip_read が返す値を決める（既定は 0）。 */
void bios_test_set_dip(uint8_t value);

/* bios_info の machine（uname の CPU の名前）を決める（既定は "test"）。 */
void bios_test_set_machine(const char *machine);

/* bios_fs_connect の答えを決める（既定は、HostFS が無い: -EIO と版 0）。 */
void bios_test_set_storage(int16_t status, uint16_t version);

/* ---- ファイル（メモリの上の小さな FS。docs/bios.md の 8 章）---- */
/*
 * bios_test_reset の後は、ルートと空の /dev だけがある。ファイルの関数は、bios_test_set_storage で決めた結果が
 * 負（既定）なら、どれも -EIO を返す（接続できていない）。
 */
#define BIOS_TEST_FS_NODES    32   /* ファイルとディレクトリの数（ルートを含む） */
#define BIOS_TEST_FS_FILE_MAX 66112 /* 1 つのファイルの大きさ（LRX の最大の 32 + 65,535 バイトが入る。0x00010240） */
#define BIOS_TEST_FS_HANDLES  16

/* コマンドの番号（呼ばれた回数と、仕掛けで使う） */
enum {
    BIOS_TEST_FS_OPEN,
    BIOS_TEST_FS_CLOSE,
    BIOS_TEST_FS_READ,
    BIOS_TEST_FS_WRITE,
    BIOS_TEST_FS_STAT,
    BIOS_TEST_FS_UNLINK,
    BIOS_TEST_FS_MKDIR,
    BIOS_TEST_FS_OPENDIR,
    BIOS_TEST_FS_READDIR,
    BIOS_TEST_FS_CLOSEDIR,
    BIOS_TEST_FS_COMMANDS
};

/* ホストの側から、ファイル（中身を置き換える）とディレクトリを作る。親が無いなどで作れなければ、テストを止める。 */
void bios_test_fs_put(const char *path, const void *data, size_t length);
void bios_test_fs_mkdir(const char *path);
/* ファイルの中身と長さ。無ければ NULL。 */
const unsigned char *bios_test_fs_get(const char *path, size_t *length);
/* 種類（BIOS_TYPE_FILE・BIOS_TYPE_DIR）。無ければ 0。 */
int bios_test_fs_type(const char *path);
/* 開いているハンドル（ファイルとディレクトリ）の数。 */
int bios_test_fs_open_handles(void);
/* コマンドが呼ばれた回数（接続していないときと、エラーを返したときも数える）と、その合計。 */
int bios_test_fs_calls(int command);
int bios_test_fs_total_calls(void);

/* 仕掛け①: command が、これから skip 回は普通に動き、その次の 1 回は、何もせずに result を返す。 */
void bios_test_fs_inject(int command, int skip, int16_t result);
/* 仕掛け②: 1 回の read・write で動かす長さの上限（0 は上限なし。既定）。 */
void bios_test_fs_set_chunk(size_t max);
/* 仕掛け③: FS の全体で、ファイルの中身が使えるバイト数（既定は、事実上の上限なし）。 */
void bios_test_fs_set_capacity(size_t bytes);

/*
 * ---- プログラムの実行（docs/bios.md の 8 章。Phase 3 から）----
 * kernel/kernel.h の app_area・program_start・program_exit の代わり（BIOS の API ではないが、ここに置く）。
 * app_area は、0x0100〜0x9FFF のちょうどの大きさの配列（共通の部分は、結果を 1 バイトずつ書き、範囲の外に書かない。
 * docs/architecture.md の AD-27。外に書けば、ASan が見つける）。bios_test_reset が 0 で埋める。
 */
/*
 * アプリの代わりの関数。program_start が、argc と argv の番地で呼ぶ。戻り値は main の戻り値（DE）で、
 * program_start は、その下位 8 ビットを返す（main の RET と同じ）。program_exit が呼ばれたら、その値を返す。
 */
typedef uint16_t (*bios_test_app_t)(uint16_t argc, uint16_t argv);
/* program_start が呼ぶ関数を決める（bios_test_reset の後は無い。無いまま呼ばれたら、テストを止める）。 */
void bios_test_set_app(bios_test_app_t app);
/* program_start が最後に受け取った値と、呼ばれた回数。 */
typedef struct {
    uint16_t entry;
    uint16_t sp;
    uint16_t argc;
    uint16_t argv;
    int      calls;
} bios_test_program_t;
const bios_test_program_t *bios_test_program(void);
/* アプリが動いているか（program_start の中か）。 */
int bios_test_program_running(void);

/*
 * OS からテストへ戻る場所。戻らない関数（入力を待ち続ける繰り返し、bios_reboot、bios_halt）から、
 * longjmp で戻る。setjmp の値で、何が起きたかが分かる。
 * 使い方: switch (setjmp(bios_test_return)) { case 0: OS の関数を呼ぶ; break; case BIOS_TEST_WAITING: ... }
 */
extern jmp_buf bios_test_return;
#define BIOS_TEST_WAITING 1 /* 入力を使い切った後も、OS が入力を待ち続けた */
#define BIOS_TEST_REBOOT  2 /* bios_reboot が呼ばれた */
#define BIOS_TEST_HALT    3 /* bios_halt が呼ばれた */

#endif
