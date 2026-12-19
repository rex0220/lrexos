/* SPDX-License-Identifier: MIT */
/*
 * エラーの英語の文（docs/syscall.md の 5 章、SC-15。要件 ERR-03、ERR-04）。
 *
 * 文は、この 1 か所にだけ書く。カーネル（kernel/error.c）と libc の両方が、この表から
 * 自分の表を作る（docs/architecture.md の AD-08）。
 *
 * 使い方: X(名前, 文) の形のマクロを定義して、LREXOS_ERRTEXT_LIST(X) を展開する。
 */
#ifndef LREXOS_ERRTEXT_H
#define LREXOS_ERRTEXT_H

#include <lrexos/errno.h>

#define LREXOS_ERRTEXT_LIST(X)                  \
    X(ENOENT, "No such file or directory")      \
    X(EINTR, "Interrupted")                     \
    X(EIO, "I/O error")                         \
    X(ENOEXEC, "Exec format error")             \
    X(EBADF, "Bad file descriptor")             \
    X(ENOMEM, "Out of memory")                  \
    X(EFAULT, "Bad address")                    \
    X(EBUSY, "Resource busy")                   \
    X(EEXIST, "File exists")                    \
    X(ENOTDIR, "Not a directory")               \
    X(EISDIR, "Is a directory")                 \
    X(EINVAL, "Invalid argument")               \
    X(EMFILE, "Too many open files")            \
    X(ENOSPC, "No space left on device")        \
    X(ENAMETOOLONG, "File name too long")       \
    X(ENOSYS, "Function not implemented")       \
    X(ENOTEMPTY, "Directory not empty")

/* 表に無い番号の文 */
#define LREXOS_ERRTEXT_UNKNOWN "Unknown error"

#endif
