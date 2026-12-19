/* SPDX-License-Identifier: MIT */
/*
 * ホストのテスト用の BIOS（docs/bios.md の 8 章）。
 *
 * Phase 1 は、コンソール・LED・DIP・接続・再起動と停止を持つ。ファイルの部分（メモリの上の小さな FS）は、
 * カーネルがファイルを扱う Phase 2 で足す。
 */
#include "bios_test.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <lrexos/bios.h>

#define OUTPUT_MAX 8192
#define FIFO_MAX   1024
#define CHUNK_MAX  64

typedef struct {
    unsigned char bytes[256];
    size_t        length;
    int           with_break; /* このかたまりと一緒に、Break のフラグが立つ */
} chunk_t;

static unsigned char output[OUTPUT_MAX];
static size_t        output_length;

static unsigned char fifo[FIFO_MAX];
static size_t        fifo_head;
static size_t        fifo_tail;

static chunk_t chunks[CHUNK_MAX];
static size_t  chunk_count;
static size_t  chunk_next;

static int break_flag;
static int cancel_count;

static uint8_t led_value;
static int     led_writes;
static uint8_t dip_value;

static int16_t  storage_status;
static uint16_t storage_version;

jmp_buf bios_test_return;

static void fail(const char *message)
{
    fprintf(stderr, "bios_test: %s\n", message);
    exit(2);
}

void bios_test_reset(void)
{
    output_length = 0;
    fifo_head = 0;
    fifo_tail = 0;
    chunk_count = 0;
    chunk_next = 0;
    break_flag = 0;
    cancel_count = 0;
    led_value = 0;
    led_writes = 0;
    dip_value = 0;
    storage_status = -5; /* -EIO: HostFS が無い */
    storage_version = 0;
}

void bios_test_set_storage(int16_t status, uint16_t version)
{
    storage_status = status;
    storage_version = version;
}

static chunk_t *new_chunk(void)
{
    chunk_t *chunk;
    if (chunk_count == CHUNK_MAX) {
        fail("too many input chunks");
    }
    chunk = &chunks[chunk_count++];
    chunk->length = 0;
    chunk->with_break = 0;
    return chunk;
}

void bios_test_input(const char *bytes, size_t length)
{
    chunk_t *chunk = new_chunk();
    if (length > sizeof chunk->bytes) {
        fail("input chunk is too long");
    }
    memcpy(chunk->bytes, bytes, length);
    chunk->length = length;
}

void bios_test_type(const char *text)
{
    bios_test_input(text, strlen(text));
}

void bios_test_break(int with_character)
{
    chunk_t *chunk = new_chunk();
    chunk->with_break = 1;
    if (with_character) {
        chunk->bytes[0] = 0x03;
        chunk->length = 1;
    }
}

void bios_test_input_with_break(const char *bytes, size_t length)
{
    chunk_t *chunk = new_chunk();
    if (length + 1 > sizeof chunk->bytes) {
        fail("input chunk is too long");
    }
    memcpy(chunk->bytes, bytes, length);
    chunk->bytes[length] = 0x03; /* Z80-Lens の Break は、受信の最後に 0x03 を足す */
    chunk->length = length + 1;
    chunk->with_break = 1;
}

const unsigned char *bios_test_output(void)
{
    return output;
}

size_t bios_test_output_length(void)
{
    return output_length;
}

void bios_test_clear_output(void)
{
    output_length = 0;
}

size_t bios_test_pending_chunks(void)
{
    return chunk_count - chunk_next;
}

size_t bios_test_unread(void)
{
    return fifo_tail - fifo_head;
}

int bios_test_cancel_count(void)
{
    return cancel_count;
}

int bios_test_break_flag(void)
{
    return break_flag;
}

uint8_t bios_test_led(void)
{
    return led_value;
}

int bios_test_led_writes(void)
{
    return led_writes;
}

void bios_test_set_dip(uint8_t value)
{
    dip_value = value;
}

/* ---- BIOS の API ---- */

void bios_init(void)
{
    break_flag = 0;
}

const bios_info_t *bios_info(void)
{
    static const bios_info_t info = {"TestBoard", "TestCPU", "test", "TestFS", 64};
    return &info;
}

void bios_reboot(void)
{
    longjmp(bios_test_return, BIOS_TEST_REBOOT);
}

void bios_halt(void)
{
    longjmp(bios_test_return, BIOS_TEST_HALT);
}

uint8_t bios_console_rx_ready(void)
{
    if (fifo_head == fifo_tail && !break_flag) {
        chunk_t *chunk;
        if (chunk_next == chunk_count) {
            /* 入力を使い切ったのに、OS がまだ待っている。 */
            longjmp(bios_test_return, BIOS_TEST_WAITING);
        }
        chunk = &chunks[chunk_next++];
        fifo_head = 0;
        fifo_tail = chunk->length;
        memcpy(fifo, chunk->bytes, chunk->length);
        if (chunk->with_break) {
            break_flag = 1;
        }
    }
    return (uint8_t)(fifo_head != fifo_tail);
}

uint8_t bios_console_getc(void)
{
    if (fifo_head == fifo_tail) {
        fail("bios_console_getc was called with no character (check rx_ready first)");
    }
    return fifo[fifo_head++];
}

void bios_console_putc(uint8_t c)
{
    if (output_length == OUTPUT_MAX) {
        fail("too much console output");
    }
    output[output_length++] = c;
}

uint8_t bios_console_break(void)
{
    return (uint8_t)break_flag;
}

void bios_console_cancel(void)
{
    break_flag = 0;
    fifo_head = 0;
    fifo_tail = 0;
    cancel_count++;
}

void bios_led_write(uint8_t value)
{
    led_value = value;
    led_writes++;
}

uint8_t bios_dip_read(void)
{
    return dip_value;
}

int16_t bios_fs_connect(uint16_t *version)
{
    *version = storage_version;
    return storage_status;
}
