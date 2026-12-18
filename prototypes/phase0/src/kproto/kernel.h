/* SPDX-License-Identifier: MIT */
/* 試作 1b: カーネルの中だけの宣言（Z80-Lens の BIOS・FD・機器・プログラム） */
#ifndef KERNEL_H
#define KERNEL_H

#include "kproto.h"

/* ---- BIOS（kproto_head.s と bios_fs.c。ボードに依存する部分） ---- */
uint8_t con_getc(void);
void con_putc(uint8_t c);
uint8_t con_break(void);
void led_out(uint8_t value);
uint8_t dip_in(void);

#define O_READ 0x01
#define O_WRITE 0x02
#define O_CREATE 0x04
#define O_TRUNC 0x08
#define O_APPEND 0x10

typedef struct {
    uint8_t type; /* 1 = ファイル、2 = ディレクトリ */
    uint32_t size;
} fs_stat_t;

typedef struct {
    uint8_t type;
    uint32_t size;
    char name[NAME_MAX + 1];
} fs_entry_t;

int16_t bios_fs_open(const char *path, uint8_t mode);
int16_t bios_fs_close(uint8_t handle);
int16_t bios_fs_read(uint8_t handle, uint8_t *buf, uint16_t len);
int16_t bios_fs_write(uint8_t handle, const uint8_t *buf, uint16_t len);
int16_t bios_fs_stat(const char *path, fs_stat_t *stat);
int16_t bios_fs_unlink(const char *path);
int16_t bios_fs_mkdir(const char *path);
int16_t bios_fs_opendir(const char *path);
int16_t bios_fs_readdir(uint8_t handle, fs_entry_t *entry);
int16_t bios_fs_closedir(uint8_t handle);

/* ---- tty.c ---- */
void tty_write(const char *buf, uint16_t len);
void tty_puts(const char *s);
int16_t tty_read_line(char *buf, uint16_t size);
int16_t tty_read(uint8_t *buf, uint16_t len);

/* ---- device.c ---- */
typedef struct device {
    const char *name;
    int16_t (*read)(uint8_t *buf, uint16_t len, uint16_t *state);
    int16_t (*write)(const uint8_t *buf, uint16_t len, uint16_t *state);
    int16_t (*close)(uint16_t *state);
} device_t;
const device_t *device_find(const char *path);
uint8_t device_count(void);
const device_t *device_at(uint8_t index);

/* ---- fd.c ---- */
#define FD_FREE 0
#define FD_TTY 1
#define FD_DEVICE 2
#define FD_FILE 3
#define FD_DIR 4
typedef struct {
    uint8_t kind;
    uint8_t mode;
    uint8_t handle;
    uint16_t state;
    const device_t *device;
} fd_t;
extern fd_t fd_table[FD_MAX];
void fd_init(void);
int16_t k_open(const char *path, uint8_t mode);
int16_t k_close(uint8_t fd);
int16_t k_read(uint8_t fd, uint8_t *buf, uint16_t len);
int16_t k_write(uint8_t fd, const uint8_t *buf, uint16_t len);
int16_t k_stat(const char *path, fs_stat_t *stat);
int16_t k_unlink(const char *path);
int16_t k_mkdir(const char *path);
int16_t k_opendir(const char *path);
int16_t k_readdir(uint8_t fd, fs_entry_t *entry);

/* ---- kernel.c ---- */
extern char cwd[PATH_MAX];
int16_t k_resolve(const char *path, char *out);
void k_put_error(const char *what, int16_t error);
void k_reboot(void);

/* ---- program.c ---- */
int16_t program_run(const char *path, uint8_t argc, char **argv);

/* ---- kproto_head.s ---- */
typedef struct {
    uint16_t entry;
    uint16_t sp;
    uint16_t argc;
    uint16_t argv;
} start_info_t;
int16_t program_start(const start_info_t *info);
void program_exit(int16_t status);

#endif
