/* SPDX-License-Identifier: MIT */
/*
 * Z80-Lens の BIOS: ファイルのバックエンド（HostFS）。docs/bios.md の 6 章。
 * ポートの手順は docs/hostfs-protocol.md の 6 章。
 *
 * - 接続（bios_fs_connect）が成功していなければ、ほかの操作はポートに触らずに -EIO を返す。
 * - 各コマンドの前に、そのコマンドが使うレジスタを毎回すべて書く（HostFS のレジスタは前の値を保つ）。
 * - HostFS の答え（STATUS・ERROR）は、負のエラー番号に変えてから返す（6.4）。返った値は、約束の範囲に
 *   あるかを確かめ、外れていたら -EIO にする（DATA を読まない。OS のメモリを壊さない）。
 * - DATA とメモリの間は、hostfs_xfer.s の INIR / OTIR で運ぶ（1 回 256 バイトまで）。
 */
#include <lrexos/bios.h>
#include <lrexos/errno.h>

#include "board.h"

static __sfr __at(PORT_HOSTFS_COMMAND) hostfs_command; /* 読むと STATUS */
static __sfr __at(PORT_HOSTFS_ERROR) hostfs_error;
static __sfr __at(PORT_HOSTFS_HANDLE) hostfs_handle;
static __sfr __at(PORT_HOSTFS_LENGTH0) hostfs_length0;
static __sfr __at(PORT_HOSTFS_LENGTH1) hostfs_length1;
static __sfr __at(PORT_HOSTFS_ARG0) hostfs_arg0;
static __sfr __at(PORT_HOSTFS_ARG1) hostfs_arg1;
static __sfr __at(PORT_HOSTFS_ARG2) hostfs_arg2;
static __sfr __at(PORT_HOSTFS_ARG3) hostfs_arg3;

/* DATA とメモリの間の転送（hostfs_xfer.s）。長さは 0〜256。 */
void hostfs_data_in(uint8_t *buf, uint16_t len);
void hostfs_data_out(const uint8_t *buf, uint16_t len);

/* 接続したかどうかの印。接続していない間、ファイルの操作はポートに触らずに -EIO を返す。 */
static uint8_t connected;

int16_t bios_fs_connect(uint16_t *version)
{
    connected = 0;
    *version = 0;

    /* RESET を先に送る（前の転送の残りがあっても、必ず成功する。BD-05）。 */
    hostfs_command = HOSTFS_CMD_RESET;
    if (hostfs_command != HOSTFS_STATUS_OK) {
        return -EIO; /* HostFS が無い（未接続のポートは 0xFF） */
    }
    hostfs_command = HOSTFS_CMD_GET_VERSION;
    if (hostfs_command != HOSTFS_STATUS_OK) {
        return -EIO;
    }
    *version = (uint16_t)(hostfs_arg0 | ((uint16_t)hostfs_arg1 << 8));
    if (*version != HOSTFS_PROTOCOL_VERSION) {
        return -EIO; /* 版が合わない（*version は読んだ値のまま） */
    }
    connected = 1;
    return 0;
}

/* ---- 共通の手順 ---- */

static void set_length(uint16_t length)
{
    hostfs_length0 = (uint8_t)length;
    hostfs_length1 = (uint8_t)(length >> 8);
}

static uint16_t get_length(void)
{
    return (uint16_t)(hostfs_length0 | ((uint16_t)hostfs_length1 << 8));
}

/* コマンドを実行し、結果を返す: 成功は 0、失敗は負のエラー番号（docs/bios.md の 6.4 の上の表）。 */
static int16_t run(uint8_t command)
{
    uint8_t status;
    uint8_t error;

    hostfs_command = command;
    status = hostfs_command;
    if (status == HOSTFS_STATUS_OK) {
        return 0;
    }
    if (status == HOSTFS_STATUS_ERROR) {
        error = hostfs_error;
        if (error != 0 && error < HOSTFS_ERROR_PROTOCOL) {
            return -(int16_t)error;
        }
    }
    return -EIO; /* 手順の誤り（0x80 以上）・コードが 0・STATUS がほかの値（0xFF を含む） */
}

/*
 * パスを取るコマンド（OPEN・STAT・UNLINK・MKDIR・OPENDIR）。接続とパスの長さを確かめてから（ここまでは
 * ポートに触らない）、LENGTH を置き、OPEN では ARGUMENT の 4 バイトにモードを置き、パスを送って実行する。
 */
static int16_t path_command(const char *path, uint8_t command, uint8_t mode)
{
    uint8_t length = 0;

    if (!connected) {
        return -EIO;
    }
    /* 長さを数える（128 バイト目で止める。HostFS の入力のバッファを超えない守り。6.1） */
    while (path[length] != '\0') {
        if (length == BIOS_PATH_MAX) {
            return -ENAMETOOLONG;
        }
        length++;
    }
    if (length == 0) {
        return -EINVAL;
    }
    set_length(length);
    if (command == HOSTFS_CMD_OPEN) {
        hostfs_arg0 = mode;
        hostfs_arg1 = 0;
        hostfs_arg2 = 0;
        hostfs_arg3 = 0;
    }
    hostfs_data_out((const uint8_t *)path, length);
    return run(command);
}

/* ハンドルだけを取るコマンド（CLOSE・READDIR・CLOSEDIR）。 */
static int16_t handle_command(uint8_t handle, uint8_t command)
{
    if (!connected) {
        return -EIO;
    }
    hostfs_handle = handle;
    return run(command);
}

/* OPEN・OPENDIR の結果: 返った HANDLE が 0〜15 なら、それを返す。 */
static int16_t handle_result(int16_t result)
{
    uint8_t handle;

    if (result < 0) {
        return result;
    }
    handle = hostfs_handle;
    if (handle > HOSTFS_HANDLE_MAX) {
        return -EIO;
    }
    return handle;
}

static uint8_t valid_type(uint8_t type)
{
    return type == BIOS_TYPE_FILE || type == BIOS_TYPE_DIR;
}

/* 記録の大きさ（位置 1〜4。リトルエンディアン）。16 ビットの半分ずつ組み立てる（コードが小さい）。 */
static uint32_t record_size(const uint8_t *record)
{
    uint16_t low = (uint16_t)(record[1] | ((uint16_t)record[2] << 8));
    uint16_t high = (uint16_t)(record[3] | ((uint16_t)record[4] << 8));

    return ((uint32_t)high << 16) | low;
}

/*
 * READ と WRITE（docs/bios.md の 6.5）。256 バイトずつコマンドを送る。
 * - READ: 返った長さが 0〜求めた長さなら受け取る。0（ファイルの終わり）か、短ければ止める。
 * - WRITE: 受け取られた長さが 1〜送った長さなら進める。短ければ止める（容量の上限）。
 * 返った長さが範囲の外なら -EIO（DATA を読まない）。途中で失敗したら、それまでの合計が 1 以上なら
 * 合計を、0 ならエラーを返す（BD-07）。buf に書くのは READ のときだけ。
 */
static int16_t transfer(uint8_t command, uint8_t handle, uint8_t *buf, uint16_t len)
{
    uint16_t total = 0;
    uint16_t want;
    uint16_t done;
    int16_t result;

    if (!connected) {
        return -EIO;
    }
    if (len > BIOS_IO_MAX) {
        return -EINVAL;
    }
    while (len != 0) {
        want = len > HOSTFS_CHUNK ? HOSTFS_CHUNK : len;
        hostfs_handle = handle;
        set_length(want);
        if (command == HOSTFS_CMD_WRITE) {
            hostfs_data_out(buf, want);
        }
        result = run(command);
        done = 0;
        if (result == 0) {
            done = get_length();
            if (done > want || (done == 0 && command == HOSTFS_CMD_WRITE)) {
                result = -EIO;
            }
        }
        if (result < 0) {
            return total != 0 ? (int16_t)total : result;
        }
        if (done == 0) {
            break; /* READ のファイルの終わり。INIR を実行しない */
        }
        if (command == HOSTFS_CMD_READ) {
            hostfs_data_in(buf, done);
        }
        buf += done;
        total += done;
        len -= done;
        if (done < want) {
            break;
        }
    }
    return (int16_t)total;
}

/* ---- 各操作（docs/bios.md の 6.3）---- */

int16_t bios_fs_open(const char *path, uint8_t mode)
{
    return handle_result(path_command(path, HOSTFS_CMD_OPEN, mode));
}

int16_t bios_fs_close(uint8_t handle)
{
    return handle_command(handle, HOSTFS_CMD_CLOSE);
}

int16_t bios_fs_read(uint8_t handle, uint8_t *buf, uint16_t len)
{
    return transfer(HOSTFS_CMD_READ, handle, buf, len);
}

/* transfer は、WRITE のときは buf に書かない。 */
int16_t bios_fs_write(uint8_t handle, const uint8_t *buf, uint16_t len)
{
    return transfer(HOSTFS_CMD_WRITE, handle, (uint8_t *)buf, len);
}

/* 記録（5 バイト）をスタックの上へ読んで確かめ、成功したときだけ *st に書く（BD-06）。 */
int16_t bios_fs_stat(const char *path, bios_stat_t *st)
{
    uint8_t record[HOSTFS_RECORD_HEAD];
    int16_t result = path_command(path, HOSTFS_CMD_STAT, 0);

    if (result < 0) {
        return result;
    }
    if (get_length() != HOSTFS_RECORD_HEAD) {
        return -EIO; /* DATA を読まない */
    }
    hostfs_data_in(record, HOSTFS_RECORD_HEAD);
    if (!valid_type(record[0])) {
        return -EIO;
    }
    st->type = record[0];
    st->size = record_size(record);
    return 0;
}

int16_t bios_fs_unlink(const char *path)
{
    return path_command(path, HOSTFS_CMD_UNLINK, 0);
}

int16_t bios_fs_mkdir(const char *path)
{
    return path_command(path, HOSTFS_CMD_MKDIR, 0);
}

int16_t bios_fs_opendir(const char *path)
{
    return handle_result(path_command(path, HOSTFS_CMD_OPENDIR, 0));
}

/*
 * 1 件を読む。記録の先頭（種類と大きさ）をスタックの上へ読んで確かめてから、名前を ent->name へ直接読む
 * （BD-06）。一覧の終わり（0）と失敗のときは、*ent を変えない。
 */
int16_t bios_fs_readdir(uint8_t handle, bios_dirent_t *ent)
{
    uint8_t record[HOSTFS_RECORD_HEAD];
    uint16_t length;
    int16_t result = handle_command(handle, HOSTFS_CMD_READDIR);

    if (result < 0) {
        return result;
    }
    length = get_length();
    if (length == 0) {
        return 0; /* 一覧の終わり。DATA を読まず、種類も確かめない */
    }
    if (length <= HOSTFS_RECORD_HEAD || length > HOSTFS_RECORD_HEAD + BIOS_NAME_MAX) {
        return -EIO;
    }
    hostfs_data_in(record, HOSTFS_RECORD_HEAD);
    if (!valid_type(record[0])) {
        return -EIO; /* 名前は読まない（出力のバッファは、次のコマンドで空になる） */
    }
    length -= HOSTFS_RECORD_HEAD;
    hostfs_data_in((uint8_t *)ent->name, length);
    ent->name[length] = '\0';
    ent->type = record[0];
    ent->size = record_size(record);
    return 1;
}

int16_t bios_fs_closedir(uint8_t handle)
{
    return handle_command(handle, HOSTFS_CMD_CLOSEDIR);
}

/* ---- v1.0 では実装しない（BD-08）。HostFS には何も送らない ---- */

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
