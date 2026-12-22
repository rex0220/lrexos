/* SPDX-License-Identifier: MIT */
/*
 * ホストのテスト用の BIOS（docs/bios.md の 8 章）。
 *
 * コンソール・LED・DIP・接続・再起動と停止と、ファイルの部分（メモリの上の小さな FS。Phase 2 で足した）を持つ。
 * ファイルの部分は、HostFS の完全な写しではない。カーネルが BIOS の戻り値を正しく扱うことを確かめるためのもの。
 */
#include "bios_test.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <lrexos/bios.h>
#include <lrexos/errno.h>

#include "../../kernel/kernel.h"

#define OUTPUT_MAX 65536 /* 1 回の write の上限（32,767 バイト）が、どれも LF（CR LF になる）でも入る */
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

static const char *info_machine = "test"; /* bios_info の machine */

jmp_buf bios_test_return;

static void fail(const char *message)
{
    fprintf(stderr, "bios_test: %s\n", message);
    exit(2);
}

/* ---- プログラムの実行（kernel/kernel.h の app_area・program_start・program_exit の代わり）---- */

uint8_t app_area[K_APP_END - K_APP_START] = {0}; /* 初期値を書き、共通の領域（common）に置かせない（大きな整列の警告を出さない） */

static bios_test_app_t     program_app;
static bios_test_program_t program_record;
static jmp_buf             program_jump;
static int                 program_running;
static int16_t             program_status;

static void program_reset(void)
{
    memset(app_area, 0, sizeof app_area);
    program_app = NULL;
    memset(&program_record, 0, sizeof program_record);
    program_running = 0;
    program_status = 0;
}

void bios_test_set_app(bios_test_app_t app)
{
    program_app = app;
}

const bios_test_program_t *bios_test_program(void)
{
    return &program_record;
}

int bios_test_program_running(void)
{
    return program_running;
}

int16_t program_start(const program_info_t *info)
{
    if (program_running) {
        fail("program_start was called while a program is running");
    }
    if (program_app == NULL) {
        fail("program_start was called with no app (use bios_test_set_app)");
    }
    program_record.entry = info->entry;
    program_record.sp = info->sp;
    program_record.argc = info->argc;
    program_record.argv = info->argv;
    program_record.calls++;
    program_running = 1;
    if (setjmp(program_jump) == 0) {
        uint16_t de = program_app(info->argc, info->argv);
        program_status = (int16_t)(de & 0xFFu); /* main の RET: DE の下位 8 ビット */
    }
    program_running = 0;
    return program_status;
}

void program_exit(int16_t status)
{
    if (!program_running) {
        fail("program_exit was called with no program running");
    }
    program_status = status;
    longjmp(program_jump, 1);
}

/* ---- ファイル（メモリの上の小さな FS）---- */

typedef struct {
    int           used;
    uint8_t       type;   /* BIOS_TYPE_FILE か BIOS_TYPE_DIR */
    int           parent; /* ルートは -1 */
    char          name[BIOS_NAME_MAX + 1];
    unsigned char data[BIOS_TEST_FS_FILE_MAX];
    size_t        size;
} fs_node_t;

typedef struct {
    int           used;
    int           node;
    int           is_dir;
    uint8_t       mode;
    size_t        pos;                         /* ファイルの位置、ディレクトリの一覧の次の番号 */
    bios_dirent_t list[BIOS_TEST_FS_NODES];    /* 開いた時点の一覧（名前のバイト順） */
    int           count;
} fs_handle_t;

/* path を探した結果 */
typedef struct {
    int         node;     /* 見つかった場所。無ければ -1 */
    int         parent;   /* 最後の名前だけが無いとき、その親（作るときに使う）。ほかは -1 */
    const char *name;     /* その名前（`/` か NUL で終わる） */
    size_t      name_len;
} fs_found_t;

static fs_node_t   nodes[BIOS_TEST_FS_NODES];
static fs_handle_t handles[BIOS_TEST_FS_HANDLES];
static int         fs_calls[BIOS_TEST_FS_COMMANDS];
static size_t      fs_chunk;
static size_t      fs_capacity;
static int         inject_command;
static int         inject_skip;
static int16_t     inject_result;

static void fs_reset(void)
{
    memset(nodes, 0, sizeof nodes);
    memset(handles, 0, sizeof handles);
    memset(fs_calls, 0, sizeof fs_calls);
    nodes[0].used = 1; /* ルート */
    nodes[0].type = BIOS_TYPE_DIR;
    nodes[0].parent = -1;
    nodes[1].used = 1; /* /dev（Z80-Lens のテストの初期 FS と同じく、空のディレクトリ） */
    nodes[1].type = BIOS_TYPE_DIR;
    nodes[1].parent = 0;
    strcpy(nodes[1].name, "dev");
    fs_chunk = 0;
    fs_capacity = (size_t)BIOS_TEST_FS_NODES * BIOS_TEST_FS_FILE_MAX;
    inject_command = -1;
}

static size_t fs_used_bytes(void)
{
    size_t total = 0;
    int    i;
    for (i = 0; i < BIOS_TEST_FS_NODES; i++) {
        if (nodes[i].used) {
            total += nodes[i].size;
        }
    }
    return total;
}

static int find_child(int dir, const char *name, size_t length)
{
    int i;
    for (i = 1; i < BIOS_TEST_FS_NODES; i++) {
        if (nodes[i].used && nodes[i].parent == dir && strlen(nodes[i].name) == length &&
            memcmp(nodes[i].name, name, length) == 0) {
            return i;
        }
    }
    return -1;
}

/* 絶対パスを探す。0、-ENOENT、-ENOTDIR、-EINVAL を返す。 */
static int16_t fs_lookup(const char *path, fs_found_t *found)
{
    int         current = 0;
    const char *p = path;

    found->node = -1;
    found->parent = -1;
    if (*p != '/') {
        return -EINVAL;
    }
    for (;;) {
        const char *name;
        size_t      length = 0;
        int         child;
        while (*p == '/') {
            p++;
        }
        if (*p == 0) {
            found->node = current;
            return 0;
        }
        name = p;
        while (*p != 0 && *p != '/') {
            p++;
            length++;
        }
        if (nodes[current].type != BIOS_TYPE_DIR) {
            return -ENOTDIR;
        }
        if (length > BIOS_NAME_MAX) {
            return -EINVAL;
        }
        child = find_child(current, name, length);
        if (child < 0) {
            const char *rest = p;
            while (*rest == '/') {
                rest++;
            }
            if (*rest == 0) {
                found->parent = current;
                found->name = name;
                found->name_len = length;
            }
            return -ENOENT;
        }
        current = child;
    }
}

static int fs_new_node(int parent, const char *name, size_t length, uint8_t type)
{
    int i;
    for (i = 1; i < BIOS_TEST_FS_NODES; i++) {
        if (!nodes[i].used) {
            memset(&nodes[i], 0, sizeof nodes[i]);
            nodes[i].used = 1;
            nodes[i].type = type;
            nodes[i].parent = parent;
            memcpy(nodes[i].name, name, length);
            nodes[i].name[length] = 0;
            return i;
        }
    }
    return -1;
}

static int node_is_open(int node, int writers_only)
{
    int i;
    for (i = 0; i < BIOS_TEST_FS_HANDLES; i++) {
        if (handles[i].used && !handles[i].is_dir && handles[i].node == node &&
            (!writers_only || (handles[i].mode & BIOS_O_WRITE) != 0)) {
            return 1;
        }
    }
    return 0;
}

static int new_handle(void)
{
    int i;
    for (i = 0; i < BIOS_TEST_FS_HANDLES; i++) {
        if (!handles[i].used) {
            memset(&handles[i], 0, sizeof handles[i]);
            handles[i].used = 1;
            return i;
        }
    }
    return -1;
}

/* 呼ばれた回数を数え、接続と仕掛けを見る。続けてよければ 1、*result を返して終えるなら 0。 */
static int fs_enter(int command, int16_t *result)
{
    fs_calls[command]++;
    if (storage_status < 0) {
        *result = -EIO;
        return 0;
    }
    if (inject_command == command) {
        if (inject_skip == 0) {
            inject_command = -1;
            *result = inject_result;
            return 0;
        }
        inject_skip--;
    }
    return 1;
}

static fs_handle_t *file_handle(uint8_t handle, uint8_t need)
{
    if (handle >= BIOS_TEST_FS_HANDLES || !handles[handle].used || handles[handle].is_dir ||
        (handles[handle].mode & need) != need) {
        return NULL;
    }
    return &handles[handle];
}

static fs_handle_t *dir_handle(uint8_t handle)
{
    if (handle >= BIOS_TEST_FS_HANDLES || !handles[handle].used || !handles[handle].is_dir) {
        return NULL;
    }
    return &handles[handle];
}

void bios_test_fs_put(const char *path, const void *data, size_t length)
{
    fs_found_t found;
    int16_t    result = fs_lookup(path, &found);
    int        node = found.node;
    if (result == -ENOENT && found.parent >= 0) {
        node = fs_new_node(found.parent, found.name, found.name_len, BIOS_TYPE_FILE);
    }
    if (node < 0 || nodes[node].type != BIOS_TYPE_FILE || length > BIOS_TEST_FS_FILE_MAX) {
        fail("bios_test_fs_put: cannot create the file");
    }
    memcpy(nodes[node].data, data, length);
    nodes[node].size = length;
}

void bios_test_fs_mkdir(const char *path)
{
    fs_found_t found;
    if (fs_lookup(path, &found) != -ENOENT || found.parent < 0 ||
        fs_new_node(found.parent, found.name, found.name_len, BIOS_TYPE_DIR) < 0) {
        fail("bios_test_fs_mkdir: cannot create the directory");
    }
}

const unsigned char *bios_test_fs_get(const char *path, size_t *length)
{
    fs_found_t found;
    if (fs_lookup(path, &found) != 0 || nodes[found.node].type != BIOS_TYPE_FILE) {
        return NULL;
    }
    *length = nodes[found.node].size;
    return nodes[found.node].data;
}

int bios_test_fs_type(const char *path)
{
    fs_found_t found;
    return fs_lookup(path, &found) == 0 ? nodes[found.node].type : 0;
}

int bios_test_fs_open_handles(void)
{
    int count = 0;
    int i;
    for (i = 0; i < BIOS_TEST_FS_HANDLES; i++) {
        count += handles[i].used;
    }
    return count;
}

int bios_test_fs_calls(int command)
{
    return fs_calls[command];
}

int bios_test_fs_total_calls(void)
{
    int total = 0;
    int i;
    for (i = 0; i < BIOS_TEST_FS_COMMANDS; i++) {
        total += fs_calls[i];
    }
    return total;
}

void bios_test_fs_inject(int command, int skip, int16_t result)
{
    inject_command = command;
    inject_skip = skip;
    inject_result = result;
}

void bios_test_fs_set_chunk(size_t max)
{
    fs_chunk = max;
}

void bios_test_fs_set_capacity(size_t bytes)
{
    fs_capacity = bytes;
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
    storage_status = -EIO; /* HostFS が無い */
    storage_version = 0;
    fs_reset();
    program_reset();
    info_machine = "test";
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

void bios_test_break_now(void)
{
    break_flag = 1;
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
    static bios_info_t info = {"TestBoard", "TestCPU", "test", "TestFS", 64};
    info.machine = info_machine;
    return &info;
}

void bios_test_set_machine(const char *machine)
{
    info_machine = machine;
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
    /*
     * 本物の接続は RESET を送り、HostFS のハンドルをすべて閉じる（docs/bios.md の 6.2。reboot で、CLOSE に
     * 失敗して残ったハンドルも閉じる。docs/syscall.md の SC-17）。ファイルの木はそのまま残す。
     */
    memset(handles, 0, sizeof handles);
    *version = storage_version;
    return storage_status;
}

int16_t bios_fs_open(const char *path, uint8_t mode)
{
    fs_found_t found;
    int16_t    result;
    int        node;
    int        handle;

    if (!fs_enter(BIOS_TEST_FS_OPEN, &result)) {
        return result;
    }
    result = fs_lookup(path, &found);
    node = found.node;
    if (result == -ENOENT && found.parent >= 0 && (mode & BIOS_O_CREATE) != 0) {
        node = -2; /* 作る（ハンドルの空きを確かめてから） */
    } else if (result < 0) {
        return result;
    } else if (nodes[node].type == BIOS_TYPE_DIR) {
        return -EISDIR;
    } else if (node_is_open(node, 1) || ((mode & BIOS_O_WRITE) != 0 && node_is_open(node, 0))) {
        return -EBUSY; /* 書き手は 1 つだけ（要件 FS-09） */
    }
    handle = new_handle();
    if (handle < 0) {
        return -EMFILE;
    }
    if (node == -2) {
        node = fs_new_node(found.parent, found.name, found.name_len, BIOS_TYPE_FILE);
        if (node < 0) {
            handles[handle].used = 0;
            return -ENOSPC;
        }
    }
    if ((mode & BIOS_O_TRUNC) != 0) {
        nodes[node].size = 0;
    }
    handles[handle].node = node;
    handles[handle].mode = mode;
    return (int16_t)handle;
}

int16_t bios_fs_close(uint8_t handle)
{
    int16_t result;
    if (!fs_enter(BIOS_TEST_FS_CLOSE, &result)) {
        return result;
    }
    if (file_handle(handle, 0) == NULL) {
        return -EBADF;
    }
    handles[handle].used = 0;
    return 0;
}

int16_t bios_fs_read(uint8_t handle, uint8_t *buf, uint16_t len)
{
    fs_handle_t *h;
    fs_node_t   *node;
    size_t       count;
    int16_t      result;

    if (!fs_enter(BIOS_TEST_FS_READ, &result)) {
        return result;
    }
    h = file_handle(handle, BIOS_O_READ);
    if (h == NULL) {
        return -EBADF;
    }
    node = &nodes[h->node];
    count = node->size - h->pos;
    if (count > len) {
        count = len;
    }
    if (fs_chunk != 0 && count > fs_chunk) {
        count = fs_chunk;
    }
    memcpy(buf, node->data + h->pos, count);
    h->pos += count;
    return (int16_t)count;
}

int16_t bios_fs_write(uint8_t handle, const uint8_t *buf, uint16_t len)
{
    fs_handle_t *h;
    fs_node_t   *node;
    size_t       count = len;
    size_t       room;
    size_t       pos;
    int16_t      result;

    if (!fs_enter(BIOS_TEST_FS_WRITE, &result)) {
        return result;
    }
    h = file_handle(handle, BIOS_O_WRITE);
    if (h == NULL) {
        return -EBADF;
    }
    node = &nodes[h->node];
    /*
     * 書く位置（APPEND は、いつも末尾）。書けたときだけ、ハンドルの位置を進める（失敗したコマンドは、ハンドルの表を
     * 変えない。docs/hostfs-protocol.md。Z80-Lens の src/hostfs と同じ）。
     */
    pos = (h->mode & BIOS_O_APPEND) != 0 ? node->size : h->pos;
    room = BIOS_TEST_FS_FILE_MAX - pos;
    if (fs_capacity < fs_used_bytes()) {
        room = 0;
    } else if (room > fs_capacity - fs_used_bytes() + (node->size - pos)) {
        room = fs_capacity - fs_used_bytes() + (node->size - pos);
    }
    if (count > room) {
        count = room;
    }
    if (fs_chunk != 0 && count > fs_chunk) {
        count = fs_chunk;
    }
    if (count == 0) {
        return -ENOSPC;
    }
    memcpy(node->data + pos, buf, count);
    h->pos = pos + count;
    if (h->pos > node->size) {
        node->size = h->pos;
    }
    return (int16_t)count;
}

int16_t bios_fs_stat(const char *path, bios_stat_t *st)
{
    fs_found_t found;
    int16_t    result;
    if (!fs_enter(BIOS_TEST_FS_STAT, &result)) {
        return result;
    }
    result = fs_lookup(path, &found);
    if (result < 0) {
        return result;
    }
    st->type = nodes[found.node].type;
    st->size = (uint32_t)nodes[found.node].size;
    return 0;
}

int16_t bios_fs_unlink(const char *path)
{
    fs_found_t found;
    int16_t    result;
    if (!fs_enter(BIOS_TEST_FS_UNLINK, &result)) {
        return result;
    }
    result = fs_lookup(path, &found);
    if (result < 0) {
        return result;
    }
    if (nodes[found.node].type == BIOS_TYPE_DIR) {
        return -EISDIR;
    }
    if (node_is_open(found.node, 0)) {
        return -EBUSY;
    }
    nodes[found.node].used = 0;
    return 0;
}

int16_t bios_fs_mkdir(const char *path)
{
    fs_found_t found;
    int16_t    result;
    if (!fs_enter(BIOS_TEST_FS_MKDIR, &result)) {
        return result;
    }
    result = fs_lookup(path, &found);
    if (result == 0) {
        return -EEXIST;
    }
    if (result != -ENOENT || found.parent < 0) {
        return result;
    }
    if (fs_new_node(found.parent, found.name, found.name_len, BIOS_TYPE_DIR) < 0) {
        return -ENOSPC;
    }
    return 0;
}

static int compare_entries(const void *a, const void *b)
{
    return strcmp(((const bios_dirent_t *)a)->name, ((const bios_dirent_t *)b)->name);
}

int16_t bios_fs_opendir(const char *path)
{
    fs_found_t   found;
    fs_handle_t *h;
    int16_t      result;
    int          handle;
    int          i;

    if (!fs_enter(BIOS_TEST_FS_OPENDIR, &result)) {
        return result;
    }
    result = fs_lookup(path, &found);
    if (result < 0) {
        return result;
    }
    if (nodes[found.node].type != BIOS_TYPE_DIR) {
        return -ENOTDIR;
    }
    handle = new_handle();
    if (handle < 0) {
        return -EMFILE;
    }
    h = &handles[handle];
    h->is_dir = 1;
    h->node = found.node;
    for (i = 1; i < BIOS_TEST_FS_NODES; i++) {
        if (nodes[i].used && nodes[i].parent == found.node) {
            bios_dirent_t *ent = &h->list[h->count++];
            ent->type = nodes[i].type;
            ent->size = (uint32_t)(nodes[i].type == BIOS_TYPE_FILE ? nodes[i].size : 0);
            strcpy(ent->name, nodes[i].name);
        }
    }
    qsort(h->list, (size_t)h->count, sizeof h->list[0], compare_entries);
    return (int16_t)handle;
}

int16_t bios_fs_readdir(uint8_t handle, bios_dirent_t *ent)
{
    fs_handle_t *h;
    int16_t      result;
    if (!fs_enter(BIOS_TEST_FS_READDIR, &result)) {
        return result;
    }
    h = dir_handle(handle);
    if (h == NULL) {
        return -EBADF;
    }
    if (h->pos >= (size_t)h->count) {
        return 0;
    }
    *ent = h->list[h->pos++];
    return 1;
}

int16_t bios_fs_closedir(uint8_t handle)
{
    int16_t result;
    if (!fs_enter(BIOS_TEST_FS_CLOSEDIR, &result)) {
        return result;
    }
    if (dir_handle(handle) == NULL) {
        return -EBADF;
    }
    handles[handle].used = 0;
    return 0;
}

int16_t bios_fs_seek(uint8_t handle, uint32_t offset)
{
    (void)handle;
    (void)offset;
    return -ENOSYS;
}

int16_t bios_fs_rename(const char *old_path, const char *new_path)
{
    (void)old_path;
    (void)new_path;
    return -ENOSYS;
}

int16_t bios_fs_rmdir(const char *path)
{
    (void)path;
    return -ENOSYS;
}
