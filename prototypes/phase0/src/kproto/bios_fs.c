/* SPDX-License-Identifier: MIT */
/*
 * 試作 1b: HostFS の BIOS（ボードに依存する部分。ポートの割り当ては試作の仮のもの）。
 *   0x40 COMMAND / STATUS  0x41 ERROR  0x42 DATA  0x43 HANDLE  0x44・0x45 LENGTH  0x46〜0x49 ARGUMENT
 * パスや結果の記録は DATA を通す（INIR / OTIR。src/hostfs_xfer.s）。
 */
#include "kernel.h"

__sfr __at(0x40) hf_command;
__sfr __at(0x41) hf_error;
__sfr __at(0x43) hf_handle;
__sfr __at(0x44) hf_length_lo;
__sfr __at(0x45) hf_length_hi;
__sfr __at(0x46) hf_arg0;

void hostfs_data_in(uint8_t *buf, uint16_t len);
void hostfs_data_out(const uint8_t *buf, uint16_t len);

#define HF_OPEN 0x02
#define HF_CLOSE 0x03
#define HF_READ 0x05
#define HF_WRITE 0x06
#define HF_STAT 0x08
#define HF_UNLINK 0x09
#define HF_MKDIR 0x0B
#define HF_OPENDIR 0x0D
#define HF_READDIR 0x0E
#define HF_CLOSEDIR 0x0F
#define HF_STATUS_ERROR 0x01
#define HF_CHUNK 256u
#define STAT_RECORD 5u

static void set_length(uint16_t length)
{
    hf_length_lo = (uint8_t)length;
    hf_length_hi = (uint8_t)(length >> 8);
}

static uint16_t get_length(void)
{
    uint16_t length = hf_length_lo;
    return length | ((uint16_t)hf_length_hi << 8);
}

/* コマンドを出し、誤りなら負の値（ERROR の番号）を返す。 */
static int16_t run(uint8_t command)
{
    hf_command = command;
    if (hf_command & HF_STATUS_ERROR) {
        return -(int16_t)hf_error;
    }
    return 0;
}

static void send_path(const char *path)
{
    uint16_t length = k_strlen(path);
    set_length(length);
    hostfs_data_out((const uint8_t *)path, length);
}

/* 結果の記録（STAT・READDIR）を、実際の長さだけ読む。長すぎれば誤り。 */
static int16_t receive_record(uint8_t *buf, uint16_t size)
{
    uint16_t length = get_length();
    if (length > size) {
        return -E_IO;
    }
    hostfs_data_in(buf, length);
    return (int16_t)length;
}

static uint32_t le32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

int16_t bios_fs_open(const char *path, uint8_t mode)
{
    int16_t result;
    send_path(path);
    hf_arg0 = mode;
    result = run(HF_OPEN);
    return result < 0 ? result : (int16_t)hf_handle;
}

int16_t bios_fs_close(uint8_t handle)
{
    hf_handle = handle;
    return run(HF_CLOSE);
}

int16_t bios_fs_read(uint8_t handle, uint8_t *buf, uint16_t len)
{
    uint16_t total = 0;
    while (len != 0) {
        uint16_t want = len > HF_CHUNK ? HF_CHUNK : len;
        uint16_t got;
        int16_t result;
        hf_handle = handle;
        set_length(want);
        result = run(HF_READ);
        if (result < 0) {
            return result;
        }
        got = get_length();
        if (got > want) {
            return -E_IO;
        }
        if (got == 0) {
            break;
        }
        hostfs_data_in(buf, got);
        buf += got;
        total += got;
        len -= got;
        if (got < want) {
            break;
        }
    }
    return (int16_t)total;
}

int16_t bios_fs_write(uint8_t handle, const uint8_t *buf, uint16_t len)
{
    uint16_t total = 0;
    while (len != 0) {
        uint16_t want = len > HF_CHUNK ? HF_CHUNK : len;
        uint16_t accepted;
        int16_t result;
        hf_handle = handle;
        set_length(want);
        hostfs_data_out(buf, want);
        result = run(HF_WRITE);
        if (result < 0) {
            return result;
        }
        accepted = get_length();
        if (accepted > want) {
            return -E_IO;
        }
        buf += accepted;
        total += accepted;
        len -= accepted;
        if (accepted < want) {
            break;
        }
    }
    return (int16_t)total;
}

int16_t bios_fs_stat(const char *path, fs_stat_t *stat)
{
    uint8_t record[STAT_RECORD];
    int16_t result;
    send_path(path);
    result = run(HF_STAT);
    if (result < 0) {
        return result;
    }
    result = receive_record(record, sizeof record);
    if (result != (int16_t)STAT_RECORD) {
        return result < 0 ? result : -E_IO;
    }
    stat->type = record[0];
    stat->size = le32(record + 1);
    return 0;
}

int16_t bios_fs_unlink(const char *path)
{
    send_path(path);
    return run(HF_UNLINK);
}

int16_t bios_fs_mkdir(const char *path)
{
    send_path(path);
    return run(HF_MKDIR);
}

int16_t bios_fs_opendir(const char *path)
{
    int16_t result;
    send_path(path);
    result = run(HF_OPENDIR);
    return result < 0 ? result : (int16_t)hf_handle;
}

/* 1 件読めたら 1、終わりなら 0、誤りは負の値。 */
int16_t bios_fs_readdir(uint8_t handle, fs_entry_t *entry)
{
    uint8_t record[STAT_RECORD + NAME_MAX];
    int16_t result;
    uint8_t name_length;
    hf_handle = handle;
    result = run(HF_READDIR);
    if (result < 0) {
        return result;
    }
    result = receive_record(record, sizeof record);
    if (result <= 0) {
        return result;
    }
    if (result <= (int16_t)STAT_RECORD) {
        return -E_IO;
    }
    entry->type = record[0];
    entry->size = le32(record + 1);
    name_length = (uint8_t)(result - (int16_t)STAT_RECORD);
    k_memcpy(entry->name, record + STAT_RECORD, name_length);
    entry->name[name_length] = '\0';
    return 1;
}

int16_t bios_fs_closedir(uint8_t handle)
{
    hf_handle = handle;
    return run(HF_CLOSEDIR);
}
