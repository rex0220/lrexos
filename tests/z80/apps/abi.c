/* SPDX-License-Identifier: MIT */
/*
 * 確認用のアプリ: 入口・終わり方・型・初期値つきの変数・BSS・SDCC の補助関数の一部
 * （docs/abi-z80.md の 2.1・4 章・7 章・10 章、docs/executable-format.md の EF-05。要件 EXE-04、EXE-05）。
 *
 * tests/z80/abi.test.ts が、シェルの行で動かし、終わった後のアプリの領域を、.noi の記号の番地で読む。
 *
 *   abi                    記録して、main から 0 を返す
 *   abi return <数>        記録して、main から <数> を返す（<数> は 10 進。先頭に - を付けてよい）
 *   abi exit <数>          記録して、exit(<数>) を呼ぶ
 *   abi write <文字列>      記録して、<文字列> と改行を lrx_syscall の write で書き、0 を返す
 *
 * 記録の後に、BSS（bss_area）と初期値つきの変数を書き換える。次に動かしたときに、入口でまた 0 と初期値に
 * 戻っていることを、テストが確かめる（ローダーが BSS を 0 にし、crt0 が初期値を写す）。
 */
#include <lrexos.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>

/* ---- テストが読む記録（どれも BSS。入口で 0）---- */
int      rec_argc;
char   **rec_argv;
uint8_t  rec_was_done;     /* 入口での rec_done（前の実行の 1 が残っていないこと） */
uint8_t  rec_bss_zero;     /* 入口で、bss_area がすべて 0 だった */
int      rec_init_value;   /* 入口での init_value */
char     rec_init_text[8]; /* 入口での init_text */
long     rec_init_long;    /* 入口での init_long */
uint8_t  rec_types[24];    /* 型の大きさと位置（record_types の順） */
int      rec_char_value;   /* (char)0xFF を int にした値（char が符号なしなら 255） */
uint8_t  rec_struct_copy;  /* 構造体の代入（___memcpy）で写せた */
int      rec_indirect;     /* 関数のポインタを通した呼び出し（___sdcc_call_iy）の結果 */
int      rec_write;        /* write モードの lrx_syscall の結果 */
uint8_t  rec_done;         /* main の終わりの近くまで来た */

/* ---- 入口で確かめるもの ---- */
uint8_t        bss_area[64];
int            init_value = 0x1234;
char           init_text[] = "init";
long           init_long = 0x12345678L;

static int twice(int value)
{
    return value * 2;
}
int (*init_function)(int) = twice; /* 初期値が関数の番地 */

static lrx_dirent_t copy_from;
static lrx_dirent_t copy_to;

static void record_types(void)
{
    uint8_t *t = rec_types;
    *t++ = (uint8_t)sizeof(char);
    *t++ = (uint8_t)sizeof(short);
    *t++ = (uint8_t)sizeof(int);
    *t++ = (uint8_t)sizeof(long);
    *t++ = (uint8_t)sizeof(long long);
    *t++ = (uint8_t)sizeof(void *);
    *t++ = (uint8_t)sizeof(int (*)(int));
    *t++ = (uint8_t)sizeof(size_t);
    *t++ = (uint8_t)sizeof(lrx_stat_t);
    *t++ = (uint8_t)offsetof(lrx_stat_t, size);
    *t++ = (uint8_t)sizeof(lrx_dirent_t);
    *t++ = (uint8_t)offsetof(lrx_dirent_t, size);
    *t++ = (uint8_t)offsetof(lrx_dirent_t, name);
    *t++ = (uint8_t)sizeof(lrx_utsname_t);
    *t++ = (uint8_t)offsetof(lrx_utsname_t, release);
    *t++ = (uint8_t)offsetof(lrx_utsname_t, machine);
    *t++ = (uint8_t)sizeof(lrx_sysargs_t);
    *t++ = (uint8_t)offsetof(lrx_sysargs_t, a0);
    *t++ = (uint8_t)offsetof(lrx_sysargs_t, a1);
    *t   = (uint8_t)offsetof(lrx_sysargs_t, a2);
    rec_char_value = (int)(char)0xFF;
}

static uint8_t all_zero(const uint8_t *bytes, size_t length)
{
    while (length > 0) {
        if (*bytes != 0) {
            return 0;
        }
        bytes++;
        length--;
    }
    return 1;
}

/* 10 進の数（先頭に - を付けてよい）。数字のほかの文字で終わる */
static int parse(const char *text)
{
    int negative = 0;
    int value    = 0;
    if (*text == '-') {
        negative = 1;
        text++;
    }
    while (*text >= '0' && *text <= '9') {
        value = value * 10 + (*text - '0');
        text++;
    }
    return negative ? -value : value;
}

int main(int argc, char **argv)
{
    rec_argc       = argc;
    rec_argv       = argv;
    rec_was_done   = rec_done;
    rec_bss_zero   = all_zero(bss_area, sizeof bss_area);
    rec_init_value = init_value;
    strcpy(rec_init_text, init_text);
    rec_init_long = init_long;
    record_types();

    memset(copy_from.name, 'n', sizeof copy_from.name);
    copy_from.type = LRX_TYPE_FILE;
    copy_from.size = 0x01020304L;
    copy_to        = copy_from;
    rec_struct_copy = (uint8_t)(memcmp(&copy_to, &copy_from, sizeof copy_to) == 0 && copy_to.name[63] == 'n');
    rec_indirect    = init_function(21);

    /* 次の実行で、入口の値が戻っていることを確かめるために、書き換える */
    memset(bss_area, 0xA5, sizeof bss_area);
    init_value = 0x5678;
    strcpy(init_text, "used");
    init_long     = 0;
    init_function = 0;
    rec_done      = 1;

    if (argc >= 3 && strcmp(argv[1], "exit") == 0) {
        exit(parse(argv[2]));
    }
    if (argc >= 3 && strcmp(argv[1], "return") == 0) {
        return parse(argv[2]);
    }
    if (argc >= 3 && strcmp(argv[1], "write") == 0) {
        lrx_sysargs_t args;
        rec_write = write(1, argv[2], strlen(argv[2]));
        args.number = LRX_SYS_WRITE;
        args.a0     = 1;
        args.a1     = (uint16_t)(uintptr_t) "\n";
        args.a2     = 1;
        (void)lrx_syscall(&args);
    }
    return 0;
}
