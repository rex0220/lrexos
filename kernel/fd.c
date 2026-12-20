/* SPDX-License-Identifier: MIT */
/*
 * FD の表と、ファイルの API（k_*）（docs/syscall.md の 1.6・3 章・9 章、docs/architecture.md の 4.1・4.2）。
 *
 * - k_* の意味と誤りの順は、システムコールの各表から「番地」の行を除いたもの（SC-02）。
 * - パスは、まず path_resolve で、カレントディレクトリから静的なバッファ（path_buf）へ解決する（AD-25）。
 *   `/dev` とその中はデバイス表（device.c）が答え、`/` の stat はここで答え、ほかは HostFS（bios_fs_*）に渡す。
 * - stat と readdir の結果の場所は、写さずにそのまま BIOS に渡す（docs/bios.md の BD-09）。
 * - FD の誤りは、すべて EBADF（SC-03）。close と closedir は、FD の検査を通ったら必ず FD を空ける（SC-17）。
 * - コマンドの前後の FD の控えと後始末（docs/architecture.md の AD-06）と、リダイレクトとパイプのために FD の項目を
 *   移す API（AD-31、AD-23）も、FD の表を直接見るので、ここに置く。
 * - パイプの一時ファイルの保護（SC-29）: シェルが立てた番号の印に当たるパスへの、アプリの書くための open と
 *   unlink を EBUSY にする。当たるのは k_app_open・k_app_unlink（システムコールの層が呼ぶ）だけ。
 */
#include <stddef.h>

#include <lrexos/bios.h>
#include <lrexos/errno.h>
#include <lrexos/types.h>

#include "kernel.h"

/* FD の種類（ビット。fd_get で、受け付ける種類をまとめて渡す）。0 は空き。 */
#define FD_FREE   0x00u
#define FD_FILE   0x01u /* HostFS のファイル */
#define FD_DIR    0x02u /* HostFS のディレクトリ */
#define FD_DEVICE 0x04u /* `/dev` のデバイス（tty を含む） */
#define FD_DEVDIR 0x08u /* `/dev` の一覧 */

#define RW (O_READ | O_WRITE)

/*
 * FD の項目（k_fd_entry_t。kernel.h）:
 *   kind  FD_*
 *   mode  O_READ・O_WRITE（ディレクトリと一覧は 0）
 *   value ファイル・ディレクトリは HostFS のハンドル、デバイスは番号、一覧は次に返す番号（0〜4）
 *   state デバイスの状態（/dev/led・/dev/dip。device.c が見る。AD-32）。開くときに 0 にする
 */
typedef k_fd_entry_t fd_entry_t;

static fd_entry_t fds[LRX_FD_MAX];
static fd_entry_t saved[3];   /* コマンドの前の FD 0〜2（AD-06） */
static uint16_t   pipe_marks; /* 守る一時ファイルの番号の印（ビット 0〜9。SC-29）。起動のたびに 0 */

static void fd_set(uint8_t fd, uint8_t kind, uint8_t mode, uint8_t value)
{
    fd_entry_t *entry = &fds[fd];
    entry->kind = kind;
    entry->mode = mode;
    entry->value = value;
    entry->state.number = 0;
    entry->state.flags = 0;
}

void k_fd_init(void)
{
    uint8_t fd;
    for (fd = 3; fd < LRX_FD_MAX; fd++) {
        fds[fd].kind = FD_FREE;
    }
    fd_set(0, FD_DEVICE, O_READ, DEV_TTY);
    fd_set(1, FD_DEVICE, O_WRITE, DEV_TTY);
    fd_set(2, FD_DEVICE, O_WRITE, DEV_TTY);
    path_cwd[0] = '/';
    path_cwd[1] = 0;
}

/* 空いている最小の FD。無ければ -EMFILE。 */
static int16_t fd_alloc(void)
{
    uint8_t fd;
    for (fd = 0; fd < LRX_FD_MAX; fd++) {
        if (fds[fd].kind == FD_FREE) {
            return fd;
        }
    }
    return -EMFILE;
}

/* fd が開いていて、種類が kinds のどれかで、向き need を持つなら、その項目。違えば NULL（SC-03）。 */
static fd_entry_t *fd_get(uint16_t fd, uint8_t kinds, uint8_t need)
{
    fd_entry_t *entry;
    if (fd >= LRX_FD_MAX) {
        return NULL;
    }
    entry = &fds[fd];
    if ((entry->kind & kinds) == 0 || (entry->mode & need) != need) {
        return NULL;
    }
    return entry;
}

/* 項目を閉じる: 先に空きにしてから、下の層を閉じる（下の層の結果によらず空く。SC-17）。 */
static int16_t entry_close(fd_entry_t *entry)
{
    uint8_t kind = entry->kind;
    entry->kind = FD_FREE;
    if (kind == FD_FILE) {
        return bios_fs_close(entry->value);
    }
    if (kind == FD_DIR) {
        return bios_fs_closedir(entry->value);
    }
    if (kind == FD_DEVICE) {
        return dev_close(entry->value, &entry->state); /* /dev/led の書きかけの行を確定する（4.3） */
    }
    return 0; /* /dev の一覧と、空の項目 */
}

/* close と closedir: FD の検査を通ったら、下の層の結果によらず FD を空ける（SC-17）。 */
static int16_t fd_release(uint16_t fd, uint8_t kinds)
{
    fd_entry_t *entry = fd_get(fd, kinds, 0);
    if (entry == NULL) {
        return -EBADF;
    }
    return entry_close(entry);
}

/* read と write（3.4・3.5 の表の順）。need は O_READ か O_WRITE。 */
static int16_t fd_io(uint8_t need, uint16_t fd, uint8_t *buf, uint16_t len)
{
    fd_entry_t *entry = fd_get(fd, FD_FILE | FD_DEVICE, need);
    if (entry == NULL) {
        return -EBADF;
    }
    if (len > LRX_IO_MAX) {
        return -EINVAL;
    }
    if (len == 0) {
        return 0; /* 何も読み書きせず、状態を進めない（SC-04） */
    }
    if (entry->kind == FD_FILE) {
        return need == O_READ ? bios_fs_read(entry->value, buf, len) : bios_fs_write(entry->value, buf, len);
    }
    return need == O_READ ? dev_read(entry->value, &entry->state, buf, len)
                          : dev_write(entry->value, &entry->state, buf, len);
}

/* パスを path_buf へ解決し、`/dev` の表（op の列）の答えを返す（0 は `/dev` の外）。 */
static int16_t path_check(uint8_t op, const char *path)
{
    int16_t result = path_resolve(path);
    if (result < 0) {
        return result;
    }
    return dev_path(op);
}

/* path_buf が、印の立った一時ファイル（K_PIPE_PREFIX と番号 1 文字）なら 1（SC-29。バイトで比べる） */
static uint8_t pipe_guarded(void)
{
    static const char prefix[] = K_PIPE_PREFIX;
    uint8_t           index;
    uint8_t           number;

    for (index = 0; index < sizeof prefix - 1; index++) {
        if (path_buf[index] != prefix[index]) {
            return 0;
        }
    }
    number = (uint8_t)(path_buf[index] - '0');
    return number < K_PIPE_COUNT && path_buf[index + 1] == 0 && ((pipe_marks >> number) & 1u) != 0;
}

/* open（3.2 の表の順）。guard なら、`/dev` の行の後に SC-29 の行を検査する（アプリのシステムコール）。 */
static int16_t open_path(const char *path, uint16_t flags, uint8_t guard)
{
    int16_t result;
    int16_t fd;
    uint8_t kind;

    result = path_resolve(path);
    if (result < 0) {
        return result;
    }
    if ((flags & ~0x1Fu) != 0 || (flags & RW) == 0 ||
        ((flags & (O_CREATE | O_TRUNC | O_APPEND)) != 0 && (flags & O_WRITE) == 0)) {
        return -EINVAL;
    }
    fd = fd_alloc(); /* 名前を探す前に確かめる（HostFS にファイルだけが作られることが無い） */
    if (fd < 0) {
        return fd;
    }
    result = dev_path((flags & O_CREATE) != 0 ? DEV_OP_CREATE : DEV_OP_OPEN);
    if (result < 0) {
        return result;
    }
    if (result != 0) { /* DEV_PATH_DEVICE + 番号（open では、`/dev` そのものは EISDIR） */
        result -= DEV_PATH_DEVICE;
        if ((flags & RW & ~dev_modes((uint8_t)result)) != 0) {
            return -EINVAL; /* デバイスに無い向き（SC-07）。作る・空にする・追記のフラグは無視する */
        }
        kind = FD_DEVICE;
    } else {
        if (guard && (flags & O_WRITE) != 0 && pipe_guarded()) {
            return -EBUSY; /* HostFS に何も送らない（SC-29） */
        }
        result = bios_fs_open(path_buf, (uint8_t)flags);
        if (result < 0) {
            return result;
        }
        kind = FD_FILE;
    }
    fd_set((uint8_t)fd, kind, (uint8_t)(flags & RW), (uint8_t)result);
    return fd;
}

int16_t k_open(const char *path, uint16_t flags)
{
    return open_path(path, flags, 0);
}

int16_t k_app_open(const char *path, uint16_t flags)
{
    return open_path(path, flags, 1);
}

int16_t k_close(uint16_t fd)
{
    return fd_release(fd, FD_FILE | FD_DEVICE);
}

int16_t k_read(uint16_t fd, uint8_t *buf, uint16_t len)
{
    return fd_io(O_READ, fd, buf, len);
}

int16_t k_write(uint16_t fd, const uint8_t *buf, uint16_t len)
{
    return fd_io(O_WRITE, fd, (uint8_t *)buf, len); /* 書く道は buf を書き換えない */
}

int16_t k_stat(const char *path, lrx_stat_t *st)
{
    int16_t result = path_check(DEV_OP_STAT, path);
    if (result < 0) {
        return result;
    }
    if (result == 0) {
        if (path_buf[1] != 0) {
            return bios_fs_stat(path_buf, st); /* 失敗したときは *st を変えない */
        }
        result = DEV_PATH_DIR; /* ルートは、HostFS に聞かない（SC-06） */
    }
    st->type = result == DEV_PATH_DIR ? LRX_TYPE_DIR : LRX_TYPE_DEV;
    st->size = 0;
    return 0;
}

/*
 * unlink（3.7 の表の順）と mkdir: `/dev` の中は、4.1 の表のとおりにどれもエラー（DEV_PATH_* を返すますが無い）。
 * guard なら、`/dev` の行の後に SC-29 の行を検査する（アプリのシステムコール）。
 */
static int16_t unlink_path(const char *path, uint8_t guard)
{
    int16_t result = path_check(DEV_OP_UNLINK, path);
    if (result != 0) {
        return result;
    }
    if (guard && pipe_guarded()) {
        return -EBUSY; /* HostFS に何も送らない（SC-29） */
    }
    return bios_fs_unlink(path_buf);
}

int16_t k_unlink(const char *path)
{
    return unlink_path(path, 0);
}

int16_t k_app_unlink(const char *path)
{
    return unlink_path(path, 1);
}

int16_t k_mkdir(const char *path)
{
    int16_t result = path_check(DEV_OP_MKDIR, path);
    if (result != 0) {
        return result;
    }
    return bios_fs_mkdir(path_buf);
}

int16_t k_opendir(const char *path)
{
    int16_t result;
    int16_t fd;
    uint8_t kind = FD_DEVDIR;

    fd = path_resolve(path);
    if (fd < 0) {
        return fd;
    }
    fd = fd_alloc();
    if (fd < 0) {
        return fd;
    }
    result = dev_path(DEV_OP_OPENDIR);
    if (result < 0) {
        return result;
    }
    if (result == 0) {
        result = bios_fs_opendir(path_buf);
        if (result < 0) {
            return result;
        }
        kind = FD_DIR;
    } else {
        result = 0; /* `/dev` の一覧。次に返す番号は 0。HostFS のハンドルを使わない */
    }
    fd_set((uint8_t)fd, kind, 0, (uint8_t)result);
    return fd;
}

int16_t k_readdir(uint16_t fd, lrx_dirent_t *ent)
{
    fd_entry_t *entry = fd_get(fd, FD_DIR | FD_DEVDIR, 0);
    if (entry == NULL) {
        return -EBADF;
    }
    if (entry->kind == FD_DIR) {
        return bios_fs_readdir(entry->value, ent);
    }
    if (entry->value >= DEV_COUNT) {
        return 0; /* 一覧の終わり（その後も 0） */
    }
    dev_entry(entry->value++, ent);
    return 1;
}

int16_t k_closedir(uint16_t fd)
{
    return fd_release(fd, FD_DIR | FD_DEVDIR);
}

void k_fd_save(void)
{
    uint8_t *from = (uint8_t *)fds;
    uint8_t *to = (uint8_t *)saved;
    uint8_t  count = sizeof saved;
    do {
        *to++ = *from++;
    } while (--count != 0);
}

/* fd（0〜2）が控えと同じなら 1 */
static uint8_t same_as_saved(uint8_t fd)
{
    return fds[fd].kind == saved[fd].kind && fds[fd].mode == saved[fd].mode && fds[fd].value == saved[fd].value;
}

void command_cleanup(void)
{
    uint8_t fd;

    /* 1. FD 3〜7 で開いているものを閉じる（空きの FD は閉じない。エラーは捨てる。SC-17） */
    for (fd = 3; fd < LRX_FD_MAX; fd++) {
        if (fds[fd].kind != FD_FREE) {
            (void)fd_release(fd, fds[fd].kind);
        }
    }
    /* 2. FD 0〜2 が控えと違えば、今の中身を閉じて、控えを戻す */
    for (fd = 0; fd < 3; fd++) {
        if (!same_as_saved(fd)) {
            if (fds[fd].kind != FD_FREE) {
                (void)fd_release(fd, fds[fd].kind);
            }
            fds[fd] = saved[fd];
        }
    }
    /* 3. tty の読み残しを捨てる（SC-14。CR の印は残す） */
    tty_discard();
}

int16_t k_fd_take(uint16_t fd, k_fd_entry_t *entry)
{
    fd_entry_t *from = fd_get(fd, FD_FILE | FD_DIR | FD_DEVICE | FD_DEVDIR, 0);
    if (from == NULL) {
        return -EBADF;
    }
    *entry = *from;
    from->kind = FD_FREE;
    return 0;
}

void k_fd_put(uint16_t fd, k_fd_entry_t *entry)
{
    if (entry->kind != FD_FREE) {
        fds[fd] = *entry; /* 今の中身は閉じない（持ち主は控え。AD-23） */
        entry->kind = FD_FREE;
    }
}

void k_fd_drop(k_fd_entry_t *entry)
{
    (void)entry_close(entry); /* 空の項目は何もしない。エラーは捨てる（AD-06 と同じ。SC-17） */
}

void k_pipe_mark(uint8_t number)
{
    pipe_marks |= (uint16_t)(1u << number);
}

void k_pipe_unmark(uint8_t number)
{
    pipe_marks &= (uint16_t)~(1u << number);
}
