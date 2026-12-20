/* SPDX-License-Identifier: MIT */
/*
 * 外部プログラムの実行: LRX の検査と読み込み、BSS、引数の配置（docs/executable-format.md の 4 章・5 章、
 * docs/architecture.md の 3.3、AD-27。要件 EXE-02〜EXE-05、ERR-05）。
 *
 * - 検査の順は executable-format.md の 4 章の表のとおり（順 7〜15 は、どれも ENOEXEC）。
 * - ヘッダ・stat の結果・引数は、静的な変数に置く（OS のスタックを深くせず、コードも小さい。EF-12）。
 *   program_run は入れ子にならない（アプリの中からは呼べない）。ヘッダは 1 バイトずつ読む。
 * - アプリのメモリには、app_area を通して書く（AD-27）。順 16 までに断ったら、アプリの領域に何も書かない。
 * - 後始末（FD を閉じる、標準入出力を戻す）は、シェルの command_cleanup が行う（AD-06）。
 */
#include <stdint.h>

#include <lrexos/errno.h>
#include <lrexos/lrx.h>
#include <lrexos/types.h>

#include "kernel.h"

static uint8_t        header[LRX_HEADER_SIZE];
static lrx_stat_t     st;
static program_info_t info;

/* 呼ばれている program_run の引数と、開いた FD */
static const char  *run_path;
static uint8_t      run_argc;
static char *const *run_argv;
static uint16_t     run_fd;
static uint16_t     image_size; /* ヘッダの image_size（順 6 の後） */

/* ヘッダの位置 0〜7 の値（識別子・形式の版・CPU・ABI・予約。順 7〜11） */
static const uint8_t header_start[LRX_OFF_RESERVED0 + 1u] = {
    LRX_MAGIC_0, LRX_MAGIC_1, LRX_MAGIC_2, LRX_MAGIC_3, LRX_FORMAT, LRX_ARCH_Z80, LRX_ABI, 0,
};

/* ヘッダの 2 バイト（リトルエンディアン） */
static uint16_t get16(uint8_t offset)
{
    return (uint16_t)(header[offset] | ((uint16_t)header[offset + 1u] << 8));
}

/*
 * len バイトを読み終えるまで、k_read を繰り返す（1 回は LRX_IO_MAX まで）。読み終えたら 0、ファイルが先に
 * 終わったら -ENOEXEC（順 6・17 の「読めた長さが短い」）、読めなければそのエラー。
 */
static int16_t read_exact(uint8_t *buf, uint16_t len)
{
    while (len != 0) {
        int16_t got = k_read(run_fd, buf, len > LRX_IO_MAX ? (uint16_t)LRX_IO_MAX : len);
        if (got <= 0) {
            return got < 0 ? got : -ENOEXEC;
        }
        buf += got;
        len -= (uint16_t)got;
    }
    return 0;
}

/* ヘッダの順 7〜15（形式の誤り）に当たれば 1。どれも ENOEXEC なので、確かめる順は結果を変えない。 */
static uint8_t bad_format(void)
{
    const uint8_t *at = header;
    const uint8_t *expect = header_start;
    uint8_t        reserved = 0;
    uint16_t       entry;

    do {
        if (*at++ != *expect++) {
            return 1; /* 順 7〜11（位置 7 の予約まで） */
        }
    } while (at != header + sizeof header_start);
    at = header + LRX_OFF_RESERVED;
    do {
        reserved |= *at++;
    } while (at != header + LRX_HEADER_SIZE);
    if (reserved != 0 ||                                  /* 順 11 */
        get16(LRX_OFF_LOAD) != LRX_LOAD ||                /* 順 12 */
        get16(LRX_OFF_STACK_SIZE) < LRX_STACK_MIN) {      /* 順 15 */
        return 1;
    }
    image_size = get16(LRX_OFF_IMAGE_SIZE);
    entry = get16(LRX_OFF_ENTRY);
    return st.size != (uint32_t)image_size + LRX_HEADER_SIZE || /* 順 13 */
           entry < LRX_LOAD || entry - LRX_LOAD >= image_size;  /* 順 14（load + image を作らない） */
}

/* 開いたファイルの、順 5〜17。0 か、負のエラー番号を返す（ファイルは閉じない）。 */
static int16_t load(void)
{
    int16_t  result;
    uint16_t room;
    uint16_t size;
    uint8_t  offset;

    /* 順 5: 開いた後の大きさ（EF-11） */
    result = k_stat(run_path, &st);
    if (result < 0) {
        return result;
    }
    if (st.size < LRX_HEADER_SIZE) {
        return -ENOEXEC;
    }
    /* 順 6 */
    result = read_exact(header, LRX_HEADER_SIZE);
    if (result < 0) {
        return result;
    }
    /* 順 7〜15 */
    if (bad_format()) {
        return -ENOEXEC;
    }
    /*
     * 順 16: load + image_size + bss_size + stack_size <= LRX_LIMIT。残りの大きさから順に引いて、16 ビットで
     * あふれずに比べる（32 ビットの和と同じ結果）。
     */
    room = LRX_LIMIT - LRX_LOAD;
    for (offset = LRX_OFF_IMAGE_SIZE; offset <= LRX_OFF_STACK_SIZE; offset += 2u) {
        size = get16(offset);
        if (size > room) {
            return -ENOMEM;
        }
        room -= size;
    }
    /* 順 17: イメージを、アプリの領域へ直接読む */
    return read_exact(K_APP_PTR(LRX_LOAD), image_size);
}

/*
 * 引数の配列と文字列が、引数の領域（256 バイト）に収まれば 1（5 章）。run_argc は 1〜16。
 * 残りの大きさから 1 バイトずつ引く（長さの和は 16 ビットで一周しうる。Codex のレビュー L2-M02）。
 * 収まらないと分かったら、文字列の残りを読まない。
 */
static uint8_t args_fit(void)
{
    uint16_t     room = (uint16_t)(K_APP_ARGS_SIZE - ((uint16_t)run_argc + 1u) * 2u); /* 配列（最後の 0 を含む）の残り */
    char *const *arg = run_argv;
    uint8_t      count = run_argc;

    do {
        const char *c = *arg++;
        do {
            if (room == 0) {
                return 0;
            }
            room--;
        } while (*c++ != '\0');
    } while (--count != 0);
    return 1;
}

/*
 * 引数（EF-09）: 0x9F00 から argv の配列（最後は 0）、その直後に文字列を順に置く。収まることは確かめてある。
 * 文字列の番地は、引数の領域の先頭からのポインタの差（0〜255）で求める。ptrdiff_t は Z80 で 16 ビットなので、
 * app_area の先頭からの差（40,000 を超える）は求めない（AD-27、Codex のレビュー L2-M01）。
 */
static void place_args(void)
{
    uint8_t     *slot = K_APP_PTR(K_APP_ARGS);
    uint8_t     *text = slot + ((uint16_t)run_argc + 1u) * 2u;
    char *const *arg = run_argv;
    uint8_t      count = run_argc;

    do {
        const char *c = *arg++;
        uint16_t    address = (uint16_t)(K_APP_ARGS + (uint16_t)(text - K_APP_PTR(K_APP_ARGS)));
        *slot++ = (uint8_t)address;
        *slot++ = (uint8_t)(address >> 8);
        while ((*text++ = (uint8_t)*c++) != 0) {
        }
    } while (--count != 0);
    slot[0] = 0;
    slot[1] = 0;
}

int16_t program_run(const char *path, uint16_t argc, char *const argv[])
{
    int16_t  result;
    uint16_t count;
    uint8_t *bss;

    /* 引数: 1〜16 個で、配列と文字列が 256 バイトに収まること（5 章。シェルからは起きない） */
    if (argc == 0 || argc > K_ARG_MAX) {
        return -EINVAL;
    }
    run_path = path;
    run_argc = (uint8_t)argc;
    run_argv = argv;
    if (!args_fit()) {
        return -EINVAL;
    }

    /* 順 1〜3: 開く前に、種類を見る（デバイスを開いて読み始めない） */
    result = k_stat(path, &st);
    if (result < 0) {
        return result;
    }
    if (st.type == LRX_TYPE_DIR) {
        return -EISDIR;
    }
    if (st.type != LRX_TYPE_FILE) {
        return -ENOEXEC;
    }
    /* 順 4 */
    result = k_open(path, O_READ);
    if (result < 0) {
        return result;
    }
    run_fd = (uint16_t)result;
    /* 順 5〜17。やめるときは 1 回だけ閉じ、閉じるときのエラーは捨てて、初めのエラーを返す */
    result = load();
    if (result < 0) {
        (void)k_close(run_fd);
        return result;
    }
    /* 順 18（失敗しても FD は空いているので、もう一度は閉じない。SC-17） */
    result = k_close(run_fd);
    if (result < 0) {
        return result;
    }

    /* BSS を 0 で埋める */
    bss = K_APP_PTR(LRX_LOAD + image_size);
    for (count = get16(LRX_OFF_BSS_SIZE); count != 0; count--) {
        *bss++ = 0;
    }
    place_args();

    info.entry = get16(LRX_OFF_ENTRY);
    info.sp = K_APP_ARGS;
    info.argc = argc;
    info.argv = K_APP_ARGS;
    return program_start(&info);
}
