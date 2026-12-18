/* SPDX-License-Identifier: MIT */
/* 試作 1b: ファイルディスクリプタ（ゲストの FD と HostFS のハンドルを別に持つ） */
#include "kernel.h"

fd_t fd_table[FD_MAX];

void fd_init(void)
{
    uint8_t index;
    k_memset(fd_table, 0, sizeof fd_table);
    for (index = 0; index < 3; index++) {
        fd_table[index].kind = FD_TTY;
        fd_table[index].mode = index == 0 ? O_READ : O_WRITE;
    }
}

static int16_t fd_alloc(void)
{
    uint8_t index;
    for (index = 0; index < FD_MAX; index++) {
        if (fd_table[index].kind == FD_FREE) {
            return (int16_t)index;
        }
    }
    return -E_MFILE;
}

static fd_t *fd_get(uint8_t fd)
{
    if (fd >= FD_MAX || fd_table[fd].kind == FD_FREE) {
        return 0;
    }
    return &fd_table[fd];
}

int16_t k_open(const char *path, uint8_t mode)
{
    char resolved[PATH_MAX];
    int16_t fd;
    int16_t result = k_resolve(path, resolved);
    const device_t *device;
    if (result < 0) {
        return result;
    }
    fd = fd_alloc();
    if (fd < 0) {
        return fd;
    }
    device = device_find(resolved);
    if (device != 0) {
        fd_table[fd].kind = FD_DEVICE;
        fd_table[fd].device = device;
        fd_table[fd].state = 0;
        fd_table[fd].mode = mode;
        return fd;
    }
    result = bios_fs_open(resolved, mode);
    if (result < 0) {
        return result;
    }
    fd_table[fd].kind = FD_FILE;
    fd_table[fd].handle = (uint8_t)result;
    fd_table[fd].mode = mode;
    return fd;
}

int16_t k_close(uint8_t fd)
{
    fd_t *entry = fd_get(fd);
    int16_t result = 0;
    if (entry == 0) {
        return -E_BADF;
    }
    if (entry->kind == FD_FILE) {
        result = bios_fs_close(entry->handle);
    } else if (entry->kind == FD_DIR) {
        result = bios_fs_closedir(entry->handle);
    } else if (entry->kind == FD_DEVICE && entry->device->close != 0) {
        result = entry->device->close(&entry->state);
    }
    entry->kind = FD_FREE;
    return result;
}

int16_t k_read(uint8_t fd, uint8_t *buf, uint16_t len)
{
    fd_t *entry = fd_get(fd);
    if (entry == 0 || (entry->mode & O_READ) == 0) {
        return -E_BADF;
    }
    if (len > 0x7FFFu) {
        return -E_INVAL;
    }
    switch (entry->kind) {
    case FD_TTY:
        return tty_read(buf, len);
    case FD_DEVICE:
        if (entry->device->read == 0) {
            return -E_BADF;
        }
        return entry->device->read(buf, len, &entry->state);
    case FD_FILE:
        return bios_fs_read(entry->handle, buf, len);
    default:
        return -E_ISDIR;
    }
}

int16_t k_write(uint8_t fd, const uint8_t *buf, uint16_t len)
{
    fd_t *entry = fd_get(fd);
    if (con_break()) {
        return -E_INTR;
    }
    if (entry == 0 || (entry->mode & O_WRITE) == 0) {
        return -E_BADF;
    }
    if (len > 0x7FFFu) {
        return -E_INVAL;
    }
    switch (entry->kind) {
    case FD_TTY:
        tty_write((const char *)buf, len);
        return (int16_t)len;
    case FD_DEVICE:
        if (entry->device->write == 0) {
            return -E_BADF;
        }
        return entry->device->write(buf, len, &entry->state);
    case FD_FILE:
        return bios_fs_write(entry->handle, buf, len);
    default:
        return -E_ISDIR;
    }
}

int16_t k_stat(const char *path, fs_stat_t *stat)
{
    char resolved[PATH_MAX];
    int16_t result = k_resolve(path, resolved);
    if (result < 0) {
        return result;
    }
    if (device_find(resolved) != 0) {
        stat->type = 3;
        stat->size = 0;
        return 0;
    }
    return bios_fs_stat(resolved, stat);
}

int16_t k_unlink(const char *path)
{
    char resolved[PATH_MAX];
    int16_t result = k_resolve(path, resolved);
    if (result < 0) {
        return result;
    }
    return bios_fs_unlink(resolved);
}

int16_t k_mkdir(const char *path)
{
    char resolved[PATH_MAX];
    int16_t result = k_resolve(path, resolved);
    if (result < 0) {
        return result;
    }
    return bios_fs_mkdir(resolved);
}

int16_t k_opendir(const char *path)
{
    char resolved[PATH_MAX];
    int16_t fd;
    int16_t result = k_resolve(path, resolved);
    if (result < 0) {
        return result;
    }
    fd = fd_alloc();
    if (fd < 0) {
        return fd;
    }
    result = bios_fs_opendir(resolved);
    if (result < 0) {
        return result;
    }
    fd_table[fd].kind = FD_DIR;
    fd_table[fd].handle = (uint8_t)result;
    fd_table[fd].mode = O_READ;
    /* /dev は HostFS の空のディレクトリ。中身は機器の表から作る（state に、出した数） */
    fd_table[fd].state = (resolved[1] == 'd' && k_strcmp(resolved, "/dev") == 0) ? 0x8000u : 0;
    return fd;
}

int16_t k_readdir(uint8_t fd, fs_entry_t *entry)
{
    fd_t *slot = fd_get(fd);
    if (slot == 0 || slot->kind != FD_DIR) {
        return -E_BADF;
    }
    if ((slot->state & 0x8000u) != 0) {
        uint8_t index = (uint8_t)slot->state;
        const char *name;
        uint8_t length;
        if (index >= device_count()) {
            return 0;
        }
        name = device_at(index)->name;
        length = (uint8_t)k_strlen(name);
        k_memcpy(entry->name, name, (uint16_t)length + 1u);
        entry->type = 3;
        entry->size = 0;
        slot->state++;
        return 1;
    }
    return bios_fs_readdir(slot->handle, entry);
}
