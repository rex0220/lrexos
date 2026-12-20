/* SPDX-License-Identifier: MIT */
/*
 * システムコールの振り分け（docs/syscall.md の 1 章・3 章、docs/architecture.md の 3.4、AD-27）。
 *
 * arch/ の RST 08h の入口（syscall_entry）が、アプリが動いているときに、OS のスタックに移ってから呼ぶ。
 * 検査の順（syscall.md の 1.3）: Break → 引数のブロックの範囲 → 番号 → 番地の引数（a0 → a1）→ k_* の検査。
 *
 * - アプリのメモリは、app_area を通して触る。整数の番地をポインタに変えない（AD-27）。
 * - 引数は、ブロックの 7 バイトをすべて読んでから処理を始める（abi-z80.md の AB-03）。結果の範囲がブロックと
 *   重なっても、動きは呼んだ時の引数で決まる。
 * - 結果の範囲は、構造体の sizeof ではなく、ABI の大きさ（LRX_*_SIZE）で検査する（ホストでは sizeof が違う）。
 * - 検査を通ったアプリのメモリは、写しを取らずに直接読み書きする（1.4）。
 * - 引数は静的な変数に置く（システムコールは入れ子にならない。OS のスタックを使わず、コードも小さい）。
 */
#include <stdint.h>

#include <lrexos/bios.h>
#include <lrexos/errno.h>
#include <lrexos/syscall.h>
#include <lrexos/types.h>
#include <lrexos/version.h>

#include "kernel.h"

/* 版の文字列は、uname の 16 バイトの欄に NUL とともに収まること（SC-08）。超えたら、ここでビルドが失敗する。 */
typedef char syscall_version_fits[(sizeof LREXOS_VERSION <= 16u) ? 1 : -1];

/* 呼ばれているシステムコールの引数 */
static uint16_t arg0;
static uint16_t arg1;
static uint16_t arg2;

/* address から length バイト（1 以上）が、アプリの領域に収まれば 1。16 ビットであふれない比べ方（1.4）。 */
static uint8_t in_app(uint16_t address, uint16_t length)
{
    return address >= K_APP_START && address < K_APP_END && length <= (uint16_t)(K_APP_END - address);
}

/*
 * 番地 address のメモリへのポインタ。領域の外の番地には、領域の先頭を返す（使わない引数と、長さ 0 の範囲のため。
 * 検査を通っていない番地から、配列の外を指すポインタを作らない）。
 */
static uint8_t *app_ptr(uint16_t address)
{
    return in_app(address, 1) ? K_APP_PTR(address) : app_area;
}

/* 範囲（1.4）。長さが 0 なら、番地を検査しない（SC-04）。 */
static int16_t check_range(uint16_t address, uint16_t length)
{
    if (length != 0 && !in_app(address, length)) {
        return -EFAULT;
    }
    return 0;
}

/*
 * パスの文字列（1.4）。1 バイトずつ、先に番地が領域の中かを確かめ（外なら EFAULT）、次に NUL かを見る。
 * 128 バイトの中に NUL が無ければ ENAMETOOLONG。
 */
static int16_t check_path(uint16_t address)
{
    uint8_t count;

    for (count = 0; count < K_PATH_SIZE; count++) {
        if (!in_app(address, 1)) {
            return -EFAULT;
        }
        if (*app_ptr(address) == 0) {
            return 0;
        }
        address++;
    }
    return -ENAMETOOLONG;
}

/*
 * 番号ごとの、番地の引数の種類（1.3 の順 4。a0 → a1 の順に検査する）。
 * ARG_PATH: a0 がパスの文字列。RANGE_*: 検査する範囲（番地と長さ）。
 */
#define ARG_PATH      0x10u
#define RANGE_NONE    0x00u
#define RANGE_A1_A2   0x01u /* a1 から a2 バイト（read・write のバッファ） */
#define RANGE_A1_STAT 0x02u /* a1 から lrx_stat_t */
#define RANGE_A1_DENT 0x03u /* a1 から lrx_dirent_t */
#define RANGE_A0_UTS  0x04u /* a0 から lrx_utsname_t */
#define RANGE_MASK    0x0Fu

static const uint8_t arg_kind[LRX_SYS_UNAME + 1] = {
    RANGE_NONE,               /* 0（未定義。使わない） */
    RANGE_NONE,               /* exit */
    ARG_PATH,                 /* open */
    RANGE_NONE,               /* close */
    RANGE_A1_A2,              /* read */
    RANGE_A1_A2,              /* write */
    ARG_PATH | RANGE_A1_STAT, /* stat */
    ARG_PATH,                 /* unlink */
    ARG_PATH,                 /* mkdir */
    ARG_PATH,                 /* opendir */
    RANGE_A1_DENT,            /* readdir */
    RANGE_NONE,               /* closedir */
    RANGE_A0_UTS,             /* uname */
};

/* 番地の引数の検査（1.4）。通れば 0、外れれば -EFAULT か -ENAMETOOLONG。 */
static int16_t check_args(uint8_t kind)
{
    if (kind & ARG_PATH) {
        int16_t result = check_path(arg0);
        if (result < 0) {
            return result;
        }
    }
    switch (kind & RANGE_MASK) {
    case RANGE_A1_A2:
        return check_range(arg1, arg2);
    case RANGE_A1_STAT:
        return check_range(arg1, LRX_STAT_SIZE);
    case RANGE_A1_DENT:
        return check_range(arg1, LRX_DIRENT_SIZE);
    case RANGE_A0_UTS:
        return check_range(arg0, LRX_UTSNAME_SIZE);
    default:
        return 0;
    }
}

/* 16 バイトの欄に、最大 15 文字を写す（残りは、先に 0 で埋めてある）。 */
static void put_name(uint8_t *field, const char *text)
{
    uint8_t index;

    for (index = 0; index < 15 && text[index] != '\0'; index++) {
        field[index] = (uint8_t)text[index];
    }
}

/* uname（3.12、SC-08）: 48 バイトを 0 で埋めてから、3 つの文字列を、16 バイトずつの欄に写す（2.3）。 */
static void uname_fill(uint8_t *out)
{
    uint8_t index;

    for (index = 0; index < LRX_UTSNAME_SIZE; index++) {
        out[index] = 0;
    }
    put_name(out, "LrexOS");
    put_name(out + 16, LREXOS_VERSION);
    put_name(out + 32, bios_info()->machine);
}

/*
 * stat と readdir の結果は、この作業の場所で受け、成功したときだけ、アプリのメモリの ABI の位置（2.3）へ
 * 1 バイトずつ書き戻す（AD-27。ホストの構造体は大きさと整列が違うので、アプリのメモリに型を通して書かない）。
 */
static union {
    lrx_stat_t   st;
    lrx_dirent_t ent;
} work;

/*
 * 先頭の 5 バイト（種類と、大きさのリトルエンディアンの 4 バイト）を書き、名前の位置を返す。readdir の結果も、
 * 共用体の共通の先頭の並び（C99 の 6.5.2.3）として、work.st で読む。
 */
static uint8_t *put_stat(uint8_t *out)
{
    uint32_t size = work.st.size;

    out[0] = work.st.type;
    out[1] = (uint8_t)size;
    out[2] = (uint8_t)(size >> 8);
    out[3] = (uint8_t)(size >> 16);
    out[4] = (uint8_t)(size >> 24);
    return out + 5;
}

/* readdir の結果: 先頭の 5 バイトと、名前を NUL まで（BIOS と同じく、NUL の後ろは書かない） */
static void put_dirent(uint8_t *out)
{
    const char *name = work.ent.name;

    out = put_stat(out);
    while ((*out++ = (uint8_t)*name++) != 0) {
    }
}

/* ブロックの 2 バイト（リトルエンディアン）を読む */
static uint16_t get16(const uint8_t *bytes)
{
    return (uint16_t)(bytes[0] | ((uint16_t)bytes[1] << 8));
}

int16_t syscall_dispatch(uint16_t block)
{
    const uint8_t *args;
    uint8_t number;
    int16_t result;

    /* 1. Break（6 章、SC-16）: 受信を捨てて ^C を出し、プログラムを終える。呼ばれたシステムコールは実行しない */
    if (bios_console_break()) {
        tty_interrupt();
        program_exit(-EINTR);
        return -EINTR; /* 戻らない */
    }
    /* 2. ブロックの 7 バイトが領域の中か（番号を読む前に） */
    if (!in_app(block, LRX_SYSARGS_SIZE)) {
        return -EFAULT;
    }
    args = app_ptr(block);
    number = args[0];
    arg0 = get16(args + 1);
    arg1 = get16(args + 3);
    arg2 = get16(args + 5);
    /* 3. 番号（SC-01） */
    if (number == 0 || number > LRX_SYS_UNAME) {
        return -ENOSYS;
    }
    /* 4. 番地の引数（a0 → a1） */
    result = check_args(arg_kind[number]);
    if (result < 0) {
        return result;
    }

    /* 5. k_*（残りの検査は k_* が行う。3 章の各表） */
    switch (number) {
    case LRX_SYS_EXIT:
        program_exit((int16_t)(arg0 & 0xFFu)); /* 終了コードは下位 8 ビット（SC-05） */
        return 0;                              /* 戻らない */
    case LRX_SYS_OPEN:
        result = k_app_open((const char *)app_ptr(arg0), arg1); /* SC-29 の行を含む */
        break;
    case LRX_SYS_CLOSE:
        result = k_close(arg0);
        break;
    case LRX_SYS_READ:
        result = k_read(arg0, app_ptr(arg1), arg2);
        break;
    case LRX_SYS_WRITE:
        result = k_write(arg0, app_ptr(arg1), arg2);
        break;
    case LRX_SYS_STAT:
        result = k_stat((const char *)app_ptr(arg0), &work.st);
        if (result == 0) {
            put_stat(app_ptr(arg1));
        }
        break;
    case LRX_SYS_UNLINK:
        result = k_app_unlink((const char *)app_ptr(arg0)); /* SC-29 の行を含む */
        break;
    case LRX_SYS_MKDIR:
        result = k_mkdir((const char *)app_ptr(arg0));
        break;
    case LRX_SYS_OPENDIR:
        result = k_opendir((const char *)app_ptr(arg0));
        break;
    case LRX_SYS_READDIR:
        result = k_readdir(arg0, &work.ent);
        if (result > 0) {
            put_dirent(app_ptr(arg1));
        }
        break;
    case LRX_SYS_CLOSEDIR:
        result = k_closedir(arg0);
        break;
    default: /* LRX_SYS_UNAME */
        uname_fill(app_ptr(arg0));
        break;
    }
    /* tty の入力待ちの Break。後始末は tty が済ませたので、プログラムを終えるだけ（SC-16） */
    if (result == -EINTR) {
        program_exit(-EINTR);
    }
    return result;
}
