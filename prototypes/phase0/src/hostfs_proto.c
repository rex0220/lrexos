/* SPDX-License-Identifier: MIT */
/*
 * Phase 0 の試作 1c: HostFS の READ / WRITE を 256 バイトずつ行う、BIOS の手順の案。
 *
 * レジスタの割り当ては、試作の仮のもの（正式なものは docs/hostfs-protocol.md で決める）:
 *   0x40 COMMAND（書く）/ STATUS（読む）  0x41 ERROR  0x42 DATA  0x43 HANDLE
 *   0x44 LENGTH の下位  0x45 LENGTH の上位（書くと要求の長さ、読むと実際の長さ）
 *
 * READ:  HANDLE・LENGTH を書いて COMMAND に READ。STATUS を見て、LENGTH から実際の長さを読み、
 *        その長さだけ DATA から読む（要求の長さを、そのまま読まない）。
 * WRITE: HANDLE・LENGTH を書き、DATA へ LENGTH バイトを書いてから COMMAND に WRITE。
 *        LENGTH から、ホストが受け取った長さを読む。
 */
#include <stdint.h>

__sfr __at(0x40) hf_command;
__sfr __at(0x41) hf_error;
__sfr __at(0x43) hf_handle;
__sfr __at(0x44) hf_length_lo;
__sfr __at(0x45) hf_length_hi;

void hostfs_data_in(uint8_t *buf, uint16_t len);
void hostfs_data_out(const uint8_t *buf, uint16_t len);

#define HF_READ 0x05
#define HF_WRITE 0x06
#define HF_STATUS_ERROR 0x01
#define HF_CHUNK 256u
#define E_IO 5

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

/* 読めたバイト数（0 = ファイルの終わり）。誤りは負の値。len は 0x7FFF まで。 */
int16_t proto_read(uint8_t handle, uint8_t *buf, uint16_t len)
{
    uint16_t total = 0;
    while (len != 0) {
        uint16_t want = len > HF_CHUNK ? HF_CHUNK : len;
        uint16_t got;
        hf_handle = handle;
        set_length(want);
        hf_command = HF_READ;
        if (hf_command & HF_STATUS_ERROR) {
            return -(int16_t)hf_error;
        }
        got = get_length();
        if (got > want) {
            return -E_IO; /* ホストが要求より多く返した: 読まずに誤りにする */
        }
        if (got == 0) {
            break;
        }
        hostfs_data_in(buf, got);
        buf += got;
        total += got;
        len -= got;
        if (got < want) {
            break; /* 短い READ: そこで止める */
        }
    }
    return (int16_t)total;
}

/* 書けたバイト数。誤りは負の値。len は 0x7FFF まで。 */
int16_t proto_write(uint8_t handle, const uint8_t *buf, uint16_t len)
{
    uint16_t total = 0;
    while (len != 0) {
        uint16_t want = len > HF_CHUNK ? HF_CHUNK : len;
        uint16_t accepted;
        hf_handle = handle;
        set_length(want);
        hostfs_data_out(buf, want);
        hf_command = HF_WRITE;
        if (hf_command & HF_STATUS_ERROR) {
            return -(int16_t)hf_error;
        }
        accepted = get_length();
        if (accepted > want) {
            return -E_IO;
        }
        buf += accepted;
        total += accepted;
        len -= accepted;
        if (accepted < want) {
            break; /* ホストが一部だけ受け取った（容量不足など） */
        }
    }
    return (int16_t)total;
}
