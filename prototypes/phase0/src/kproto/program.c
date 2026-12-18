/* SPDX-License-Identifier: MIT */
/*
 * 試作 1b: LRX の検査と読み込み、起動、終了の受け取り、システムコールの振り分け。
 *
 * LRX のヘッダ（32 バイト、リトルエンディアン。試作の仮の並び）:
 *   +0 "LRX" 0x1A  +4 形式の版  +5 CPU（1 = Z80）  +6 ABI の版  +7 予約
 *   +8 ロード番地  +10 入口  +12 イメージの長さ  +14 BSS の長さ  +16 スタックの長さ  +18〜31 予約（0）
 */
#include "kernel.h"

#define LRX_HEADER_SIZE 32u
#define LRX_FORMAT 1u
#define LRX_ARCH_Z80 1u
#define LRX_ABI 1u
#define ARGS_AREA 256u /* 引数の文字と argv の並びを置く場所（アプリ領域の上の端） */

typedef struct {
    uint8_t magic[4];
    uint8_t format;
    uint8_t arch;
    uint8_t abi;
    uint8_t reserved0;
    uint16_t load;
    uint16_t entry;
    uint16_t image_size;
    uint16_t bss_size;
    uint16_t stack_size;
    uint8_t reserved[14];
} lrx_header_t;

static int16_t lrx_check(const lrx_header_t *h, uint32_t file_size)
{
    uint32_t end;
    uint8_t index;
    if (h->magic[0] != 'L' || h->magic[1] != 'R' || h->magic[2] != 'X' || h->magic[3] != 0x1A) {
        return -E_NOEXEC;
    }
    if (h->format != LRX_FORMAT || h->arch != LRX_ARCH_Z80 || h->abi != LRX_ABI) {
        return -E_NOEXEC;
    }
    for (index = 0; index < sizeof h->reserved; index++) {
        if (h->reserved[index] != 0) {
            return -E_NOEXEC;
        }
    }
    if (file_size != (uint32_t)LRX_HEADER_SIZE + h->image_size) {
        return -E_NOEXEC;
    }
    if (h->load < APP_START || h->entry < h->load || h->entry >= (uint32_t)h->load + h->image_size) {
        return -E_NOEXEC;
    }
    end = (uint32_t)h->load + h->image_size + h->bss_size + h->stack_size + ARGS_AREA;
    if (end > APP_END) {
        return -E_NOMEM;
    }
    return 0;
}

/* exit の戻り値を受け取る場所（program_start が返す） */
int16_t program_run(const char *path, uint8_t argc, char **argv)
{
    lrx_header_t header;
    fs_stat_t stat;
    start_info_t info;
    int16_t fd;
    int16_t result;
    uint16_t top = APP_END - ARGS_AREA;
    char **user_argv;
    char *strings;
    uint8_t index;

    result = k_stat(path, &stat);
    if (result < 0) {
        return result;
    }
    if (stat.type != 1) {
        return -E_NOEXEC;
    }
    fd = k_open(path, O_READ);
    if (fd < 0) {
        return fd;
    }
    result = k_read((uint8_t)fd, (uint8_t *)&header, LRX_HEADER_SIZE);
    if (result == (int16_t)LRX_HEADER_SIZE) {
        result = lrx_check(&header, stat.size);
    } else if (result >= 0) {
        result = -E_NOEXEC;
    }
    if (result == 0) {
        result = k_read((uint8_t)fd, (uint8_t *)header.load, header.image_size);
        if (result >= 0 && (uint16_t)result != header.image_size) {
            result = -E_NOEXEC;
        }
    }
    k_close((uint8_t)fd);
    if (result < 0) {
        return result;
    }
    k_memset((uint8_t *)(header.load + header.image_size), 0, header.bss_size);

    /* 引数: アプリ領域の上の端に、argv の並びと文字を写す */
    user_argv = (char **)top;
    strings = (char *)(top + (uint16_t)(argc + 1u) * 2u);
    for (index = 0; index < argc; index++) {
        uint16_t length = k_strlen(argv[index]) + 1u;
        if ((uint16_t)(strings + length) > APP_END) {
            return -E_NOMEM;
        }
        k_memcpy(strings, argv[index], length);
        user_argv[index] = strings;
        strings += length;
    }
    user_argv[argc] = 0;

    info.entry = header.entry;
    info.sp = top;
    info.argc = argc;
    info.argv = top;
    return program_start(&info);
}

/* ---- システムコール（RST 08h。HL = 引数のブロック、戻り値は DE） ---- */
typedef struct {
    uint8_t number;
    uint16_t a0;
    uint16_t a1;
    uint16_t a2;
} sysargs_t;

enum {
    SYS_EXIT = 0,
    SYS_OPEN,
    SYS_CLOSE,
    SYS_READ,
    SYS_WRITE,
    SYS_STAT,
    SYS_UNLINK,
    SYS_MKDIR,
    SYS_OPENDIR,
    SYS_READDIR,
    SYS_CLOSEDIR,
    SYS_UNAME,
    SYS_COUNT
};

/* アプリの領域の中か（ポインタと長さの検査） */
static uint8_t user_range(uint16_t address, uint16_t length)
{
    return address >= APP_START && address <= APP_END && length <= (uint16_t)(APP_END - address);
}

/* アプリの文字列が、アプリの領域の中で PATH_MAX までに終わっているか */
static uint8_t user_string(uint16_t address)
{
    uint16_t index;
    for (index = 0; index < PATH_MAX; index++) {
        if (!user_range(address + index, 1)) {
            return 0;
        }
        if (*(const char *)(address + index) == '\0') {
            return 1;
        }
    }
    return 0;
}

static const char uname_text[] = "LrexOS 0.0.0-proto z80";

int16_t syscall_dispatch(sysargs_t *a)
{
    if (!user_range((uint16_t)a, sizeof *a)) {
        return -E_FAULT;
    }
    switch (a->number) {
    case SYS_EXIT:
        program_exit((int16_t)a->a0);
        return 0;
    case SYS_OPEN:
    case SYS_STAT:
    case SYS_UNLINK:
    case SYS_MKDIR:
    case SYS_OPENDIR:
        if (!user_string(a->a0)) {
            return -E_FAULT;
        }
        break;
    case SYS_READ:
    case SYS_WRITE:
        if (!user_range(a->a1, a->a2)) {
            return -E_FAULT;
        }
        break;
    case SYS_READDIR:
        if (!user_range(a->a1, sizeof(fs_entry_t))) {
            return -E_FAULT;
        }
        break;
    case SYS_UNAME:
        if (!user_range(a->a0, a->a1)) {
            return -E_FAULT;
        }
        break;
    default:
        break;
    }
    switch (a->number) {
    case SYS_OPEN:
        return k_open((const char *)a->a0, (uint8_t)a->a1);
    case SYS_CLOSE:
        return k_close((uint8_t)a->a0);
    case SYS_READ:
        return k_read((uint8_t)a->a0, (uint8_t *)a->a1, a->a2);
    case SYS_WRITE:
        return k_write((uint8_t)a->a0, (const uint8_t *)a->a1, a->a2);
    case SYS_STAT:
        if (!user_range(a->a1, sizeof(fs_stat_t))) {
            return -E_FAULT;
        }
        return k_stat((const char *)a->a0, (fs_stat_t *)a->a1);
    case SYS_UNLINK:
        return k_unlink((const char *)a->a0);
    case SYS_MKDIR:
        return k_mkdir((const char *)a->a0);
    case SYS_OPENDIR:
        return k_opendir((const char *)a->a0);
    case SYS_READDIR:
        return k_readdir((uint8_t)a->a0, (fs_entry_t *)a->a1);
    case SYS_CLOSEDIR:
        return k_close((uint8_t)a->a0);
    case SYS_UNAME:
        if (a->a1 < sizeof uname_text) {
            return -E_INVAL;
        }
        k_memcpy((void *)a->a0, uname_text, sizeof uname_text);
        return (int16_t)(sizeof uname_text - 1u);
    default:
        return -E_NOSYS;
    }
}
