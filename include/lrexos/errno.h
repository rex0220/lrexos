/* SPDX-License-Identifier: MIT */
/*
 * LrexOS のエラー番号（docs/syscall.md の 5 章。要件 ERR-01）。
 *
 * 値は、HostFS の ERROR のコードと同じ値にしてある（BIOS は符号を変えるだけで渡せる）。
 * 関数は、エラーを「番号の符号を変えた負の値」で返す（例: -ENOENT）。
 *
 * ホストのテストでは、このヘッダを include するファイルで、ホストの <errno.h> を include しない
 * （macOS などでは、ENAMETOOLONG・ENOSYS・ENOTEMPTY の値が違う）。同じ名前が違う値で定義済みなら、
 * 下の検査で止まる。
 */
#ifndef LREXOS_ERRNO_H
#define LREXOS_ERRNO_H

#if defined(ENOENT) && ENOENT != 2
#error "lrexos/errno.h: ENOENT が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(EINTR) && EINTR != 4
#error "lrexos/errno.h: EINTR が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(EIO) && EIO != 5
#error "lrexos/errno.h: EIO が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(ENOEXEC) && ENOEXEC != 8
#error "lrexos/errno.h: ENOEXEC が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(EBADF) && EBADF != 9
#error "lrexos/errno.h: EBADF が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(ENOMEM) && ENOMEM != 12
#error "lrexos/errno.h: ENOMEM が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(EFAULT) && EFAULT != 14
#error "lrexos/errno.h: EFAULT が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(EBUSY) && EBUSY != 16
#error "lrexos/errno.h: EBUSY が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(EEXIST) && EEXIST != 17
#error "lrexos/errno.h: EEXIST が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(ENOTDIR) && ENOTDIR != 20
#error "lrexos/errno.h: ENOTDIR が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(EISDIR) && EISDIR != 21
#error "lrexos/errno.h: EISDIR が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(EINVAL) && EINVAL != 22
#error "lrexos/errno.h: EINVAL が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(EMFILE) && EMFILE != 24
#error "lrexos/errno.h: EMFILE が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(ENOSPC) && ENOSPC != 28
#error "lrexos/errno.h: ENOSPC が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(ENAMETOOLONG) && ENAMETOOLONG != 36
#error "lrexos/errno.h: ENAMETOOLONG が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(ENOSYS) && ENOSYS != 38
#error "lrexos/errno.h: ENOSYS が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif
#if defined(ENOTEMPTY) && ENOTEMPTY != 39
#error "lrexos/errno.h: ENOTEMPTY が違う値で定義されている（ホストの <errno.h> と一緒に include しない）"
#endif

#define ENOENT       2  /* No such file or directory */
#define EINTR        4  /* Interrupted（OS の中だけ。Ctrl-C） */
#define EIO          5  /* I/O error */
#define ENOEXEC      8  /* Exec format error */
#define EBADF        9  /* Bad file descriptor */
#define ENOMEM       12 /* Out of memory */
#define EFAULT       14 /* Bad address */
#define EBUSY        16 /* Resource busy */
#define EEXIST       17 /* File exists */
#define ENOTDIR      20 /* Not a directory */
#define EISDIR       21 /* Is a directory */
#define EINVAL       22 /* Invalid argument */
#define EMFILE       24 /* Too many open files */
#define ENOSPC       28 /* No space left on device */
#define ENAMETOOLONG 36 /* File name too long */
#define ENOSYS       38 /* Function not implemented */
#define ENOTEMPTY    39 /* Directory not empty（v1.0 は返さない） */

#endif
