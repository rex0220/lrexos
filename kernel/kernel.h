/* SPDX-License-Identifier: MIT */
/*
 * カーネルの内部の API（共通の部分。docs/architecture.md の 1.3）。
 *
 * 常駐シェル（shell/）は、この API を直接呼ぶ（要件 SH-01）。アプリには見せない。
 * 共通の部分は、固定幅の整数型だけを使い、ポートの番号や SDCC の拡張を持ち込まない（要件 BSP-05）。
 */
#ifndef LREXOS_KERNEL_H
#define LREXOS_KERNEL_H

#include <stdint.h>

#include <lrexos/types.h>

/* ---- 資源の上限（要件 MEM-05）---- */
#define K_LINE_MAX  127                /* コマンド行と、tty の 1 行の文字数（改行と NUL を除く） */
#define K_ARG_MAX   16                 /* 引数の数（コマンド名を含む） */
#define K_PATH_SIZE (LRX_PATH_MAX + 1) /* パスのバッファの大きさ（NUL を含む） */

/* ---- 小さな関数（kernel/klib.c）---- */
uint16_t k_strlen(const char *s);
/* 2 つの文字列が同じなら 1、違えば 0。 */
uint8_t k_streq(const char *a, const char *b);
/* 10 進にして buf に書き、NUL で終える。文字数を返す。buf は 6 バイト以上。 */
uint8_t k_format_u16(uint16_t value, char *buf);
/* 16 進 4 桁（大文字）にして buf に書き、NUL で終える。buf は 5 バイト以上。 */
void k_format_hex16(uint16_t value, char *buf);

/* ---- エラーの文（kernel/error.c。docs/syscall.md の 5 章）---- */
/* エラー番号の英語の文。負の値でも正の値でもよい。表に無ければ "Unknown error"。 */
const char *k_strerror(int16_t error);

/* ---- tty（kernel/tty.c。docs/syscall.md の 4.2）---- */
void tty_init(void);
/* len バイトをコンソールへ送る（LF の前に CR を足す）。len を返す。 */
int16_t tty_write(const uint8_t *buf, uint16_t len);
/* NUL で終わる文字列を送る（OS の表示のための近道）。 */
void tty_puts(const char *s);
/*
 * アプリの read: 行の単位で受け、多くても 1 行を返す（終わりの改行は LF）。
 * 行の先頭の Ctrl-D は 0（EOF）。Ctrl-C は、後始末（tty_interrupt）をして -EINTR。
 */
int16_t tty_read(uint8_t *buf, uint16_t len);
/*
 * シェルの行の入力: 1 行を受け、改行を除いて buf に置き、NUL で終える（buf は K_LINE_MAX + 1 バイト）。
 * 文字数を返す。Ctrl-C は、後始末をして -EINTR。Ctrl-D は無視する。
 */
int16_t tty_read_line(char *buf);
/* プログラムの終わりの後始末: 読み残しを捨てる（CR の印は残す）。 */
void tty_discard(void);
/* Ctrl-C の後始末: Break と受信の文字を捨て、行のバッファと CR の印を消し、コンソールに ^C と改行を出す。 */
void tty_interrupt(void);

/* ---- パスの解決（fs/path.c。docs/syscall.md の 1.5、docs/architecture.md の AD-25）---- */
extern char path_cwd[K_PATH_SIZE]; /* カレントディレクトリ（正規化した絶対パス。ルートは "/"） */
extern char path_buf[K_PATH_SIZE]; /* path_resolve の結果 */
/*
 * path を path_cwd から解決し、正規化した絶対パスを path_buf に書いて、その長さ（1〜127）を返す。
 * 誤りは -ENOENT・-EINVAL・-ENAMETOOLONG（path_buf の中身は決まらない）。
 */
int16_t path_resolve(const char *path);

/* ---- `/dev`（kernel/device.c。docs/syscall.md の 4 章）---- */
/* デバイスの番号（一覧の順） */
#define DEV_DIP   0
#define DEV_LED   1
#define DEV_NULL  2
#define DEV_TTY   3
#define DEV_COUNT 4

/* dev_path の操作（4.1 の表の列。open は、O_CREATE の有無で分ける） */
#define DEV_OP_OPEN    0
#define DEV_OP_CREATE  1
#define DEV_OP_STAT    2
#define DEV_OP_UNLINK  3
#define DEV_OP_MKDIR   4
#define DEV_OP_OPENDIR 5
#define DEV_OPS        6

/* dev_path の、エラーでない戻り値 */
#define DEV_PATH_DIR    1 /* `/dev` そのもの */
#define DEV_PATH_DEVICE 2 /* `/dev/<デバイス>`。DEV_PATH_DEVICE + デバイスの番号を返す */
/*
 * path_buf（正規化した絶対パス）が `/dev` の中なら、操作 op への 4.1 の表の答え（負のエラー番号か DEV_PATH_*）を
 * 返す。`/dev` の外なら 0（HostFS に渡す）。
 */
int16_t dev_path(uint8_t op);
/* デバイスが受け付ける向き（O_READ・O_WRITE。SC-07） */
uint8_t dev_modes(uint8_t device);
/* `/dev` の一覧の 1 件（種類はデバイス、大きさは 0） */
void    dev_entry(uint8_t device, lrx_dirent_t *ent);
/*
 * デバイスの状態（FD ごと。docs/architecture.md の AD-32）。FD の項目の中に持ち、open で 0 に戻す。中身は device.c
 * だけが見る（/dev/led は書きかけの行の数と印、/dev/dip は読んだ値と印と位置。docs/syscall.md の 4.3・4.4）。
 */
typedef struct {
    uint8_t number;
    uint8_t flags;
} dev_state_t;
/* デバイスの読み書き（len は 1〜32,767）。state は、その FD の状態 */
int16_t dev_read(uint8_t device, dev_state_t *state, uint8_t *buf, uint16_t len);
int16_t dev_write(uint8_t device, dev_state_t *state, const uint8_t *buf, uint16_t len);
/* デバイスを閉じる: /dev/led の書きかけの行を確定する（誤りの行なら -EINVAL。4.3）。ほかは 0 */
int16_t dev_close(uint8_t device, dev_state_t *state);

/* ---- FD とファイルの API（kernel/fd.c。docs/syscall.md の 1.6・3 章・9 章）---- */
/*
 * k_* の意味と誤りの順は、システムコールの各表から「番地」の行を除いたもの。シェルが直接呼ぶ（要件 SH-01）。
 * FD とフラグは符号なしの 16 ビットで受ける（SC-03 の「8 以上」）。戻り値は、0 以上が成功、負がエラー番号。
 */
/* FD 0 を読むための tty、1・2 を書くための tty にし、ほかを空ける。カレントディレクトリを / にする。 */
void    k_fd_init(void);
int16_t k_open(const char *path, uint16_t flags);
int16_t k_close(uint16_t fd);
int16_t k_read(uint16_t fd, uint8_t *buf, uint16_t len);
int16_t k_write(uint16_t fd, const uint8_t *buf, uint16_t len);
int16_t k_stat(const char *path, lrx_stat_t *st);
int16_t k_unlink(const char *path);
int16_t k_mkdir(const char *path);
int16_t k_opendir(const char *path);
int16_t k_readdir(uint16_t fd, lrx_dirent_t *ent);
int16_t k_closedir(uint16_t fd);
/*
 * アプリのシステムコールの open と unlink（syscall_dispatch だけが呼ぶ）。k_open・k_unlink と同じ表を、`/dev` の行の
 * 後に、パイプの一時ファイルを守る行（SC-29。印の立った一時ファイルへの書く open と unlink は -EBUSY）を足して検査する。
 */
int16_t k_app_open(const char *path, uint16_t flags);
int16_t k_app_unlink(const char *path);

/*
 * コマンドの前後（docs/architecture.md の AD-06。要件 EXE-06）。シェルは、どのコマンドの前にも k_fd_save を、
 * 後にも command_cleanup を呼ぶ。
 */
/* FD 0〜2 の今の中身を、控えに写す。 */
void    k_fd_save(void);
/*
 * 後始末: FD 3〜7 で開いているものを閉じ、FD 0〜2 が控えと違えば、今の中身を閉じて控えを戻し、tty の読み残しを
 * 捨てる。閉じるときのエラーは捨てる（FD は必ず空く。SC-17）。
 */
void    command_cleanup(void);

/*
 * FD の項目を移す（リダイレクトとパイプ。docs/architecture.md の AD-31、AD-23）。シェルだけが使う。
 * 項目の持ち主は、いつも 1 つ（FD の表か、シェルの置き場のどちらか）。
 */
/*
 * FD の項目（種類・向き・値・デバイスの状態。AD-32）。中身は kernel/fd.c だけが見る（状態は device.c に渡す）。
 * 種類が 0（空き）の項目は、何も持たない。項目を写すと、デバイスの状態も一緒に移る。
 */
typedef struct {
    uint8_t     kind;
    uint8_t     mode;
    uint8_t     value;
    dev_state_t state;
} k_fd_entry_t;
/* fd の項目を entry に移し、fd を空きにする。0 か、fd が 8 以上か空きなら -EBADF（entry は変えない）。 */
int16_t k_fd_take(uint16_t fd, k_fd_entry_t *entry);
/* entry を fd（0〜7）に置き、entry を空にする。fd の今の中身は閉じない。entry が空なら何もしない。 */
void    k_fd_put(uint16_t fd, k_fd_entry_t *entry);
/* entry を、FD の表を通さずに閉じて空にする（保留の出力）。空なら何もしない。閉じるときのエラーは捨てる。 */
void    k_fd_drop(k_fd_entry_t *entry);

/*
 * パイプの一時ファイル（docs/architecture.md の AD-23、docs/syscall.md の SC-29）。名前は K_PIPE_PREFIX と、
 * 番号（0〜K_PIPE_COUNT - 1）の 1 文字。シェルが、作った時に印を立て、消すのを試した時に消す。
 */
#define K_PIPE_PREFIX "/tmp/.pipe"
#define K_PIPE_COUNT  10u
void    k_pipe_mark(uint8_t number);
void    k_pipe_unmark(uint8_t number);

/* ---- アプリの領域と、CPU に固有の入口（docs/architecture.md の AD-27、docs/abi-z80.md の 6 章）---- */
#define K_APP_START 0x0100u /* アプリの領域の始まり（ABI v1。要件 MEM-01） */
#define K_APP_END   0xA000u /* アプリの領域の終わりの次の番地 */
/*
 * アプリの領域のメモリ。番地 a のバイトは app_area[a - K_APP_START]。Z80 では arch/ が番地 0x0100 の記号として置き、
 * ホストのテストでは配列。共通の部分は、整数の番地をポインタに変えず、これを通して触る。
 * K_APP_PTR は、領域の中の番地にだけ使う。
 */
extern uint8_t app_area[];
#define K_APP_PTR(address) (&app_area[(uint16_t)((address) - K_APP_START)])
/*
 * 引数の領域の始まりと、アプリの初めの SP（v1.0 の OS の値で、ABI v1 の約束ではない。docs/abi-z80.md の AB-01）。
 * 領域は 256 バイト（docs/executable-format.md の 5 章、EF-09）。
 */
#define K_APP_ARGS      0x9F00u
#define K_APP_ARGS_SIZE 256u

/* program_start に渡す、プログラムを始めるための値（並びは abi-z80.md の 6 章。2 バイトずつ） */
typedef struct {
    uint16_t entry; /* 入口の番地 */
    uint16_t sp;    /* 初めの SP */
    uint16_t argc;
    uint16_t argv;  /* argv の配列の番地 */
} program_info_t;

/*
 * アプリを始める（arch/）。アプリが終わると、program_exit に渡された値（0〜255 の終了コードか、負のエラー番号）を
 * 返す。入口から RET で戻った場合は、DE の下位 8 ビット。
 */
int16_t program_start(const program_info_t *info);
/* アプリを終えて、program_start を呼んだところへ戻る（arch/）。戻らない。 */
void program_exit(int16_t status);
/*
 * システムコールの振り分け（kernel/syscall.c）。arch/ の RST 08h の入口が、OS のスタックに移ってから呼ぶ。
 * block は引数のブロックの番地。戻り値は結果（DE）。exit と Ctrl-C では戻らない（program_exit）。
 */
int16_t syscall_dispatch(uint16_t block);

/*
 * 外部プログラムを実行する（kernel/program.c。docs/executable-format.md の 4 章・5 章、EF-12）。
 * path の LRX を検査して読み込み、argv（argc 個。argv[0] は打った名前）を引数の領域に置いて動かす。
 * 戻り値は、終了コード（0〜255）か、Ctrl-C の -EINTR か、実行できなかったときの負のエラー番号。
 * 後始末は行わない（シェルが command_cleanup を呼ぶ）。
 */
int16_t program_run(const char *path, uint16_t argc, char *const argv[]);

/* ---- 起動（kernel/main.c）---- */
void kmain(void);                                /* arch/ の起動のコードが呼ぶ。戻らない */
/* 起動のときの HostFS への接続の結果。0 は接続できた。負の値はエラー番号（接続できていない）。 */
int16_t kernel_storage_status(void);
/* 受信してまだ読んでいない文字を捨ててから、起動し直す（docs/architecture.md の AD-20）。戻らない。 */
void kernel_reboot(void);
void kernel_unexpected_rst(uint16_t address);    /* arch/ が、予期しない RST で呼ぶ */

#endif
