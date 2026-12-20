/* SPDX-License-Identifier: MIT */
/*
 * Z80-Lens のボードの、ポートの番号とビット（docs/bios.md の 7 章。要件 PLT-03）。
 *
 * このヘッダと SDCC の拡張（__sfr __at）は、boards/z80-lens/ の中だけで使う。
 * 共通の部分（kernel/・fs/・shell/）からは include しない（docs/architecture.md の AD-01）。
 */
#ifndef LREXOS_BOARD_Z80_LENS_H
#define LREXOS_BOARD_Z80_LENS_H

/* UART（コンソール） */
#define PORT_UART_DATA   0x00 /* 読むと受信した文字、書くと送信 */
#define PORT_UART_STATUS 0x01 /* 読むと状態、書くと制御 */

#define UART_STATUS_RX_READY 0x01 /* 受信した文字がある */
#define UART_STATUS_TX_READY 0x02 /* 送れる */
#define UART_STATUS_BREAK    0x04 /* Break（Ctrl-C）が来ている */

#define UART_CONTROL_CLEAR_RX    0x01 /* 受信 FIFO を空にする */
#define UART_CONTROL_CLEAR_BREAK 0x02 /* Break のフラグを消す */

/* LED と DIP スイッチ */
#define PORT_LED 0x10
#define PORT_DIP 0x11

/* HostFS（docs/hostfs-protocol.md の 2 章） */
#define PORT_HOSTFS_COMMAND 0x40 /* 読むと STATUS、書くとコマンドを実行 */
#define PORT_HOSTFS_ERROR   0x41
#define PORT_HOSTFS_DATA    0x42
#define PORT_HOSTFS_HANDLE  0x43
#define PORT_HOSTFS_LENGTH0 0x44
#define PORT_HOSTFS_LENGTH1 0x45
#define PORT_HOSTFS_ARG0    0x46
#define PORT_HOSTFS_ARG1    0x47
#define PORT_HOSTFS_ARG2    0x48
#define PORT_HOSTFS_ARG3    0x49

#define HOSTFS_STATUS_OK    0x00 /* 成功。HostFS が無いポートは 0xFF を返す */
#define HOSTFS_STATUS_ERROR 0x01 /* 失敗。ERROR にコードがある */

/* ERROR の 0x01〜0x7F は LrexOS のエラー番号と同じ値。0x80 以上は手順の誤り（BIOS は EIO にする） */
#define HOSTFS_ERROR_PROTOCOL 0x80

/* コマンド（docs/hostfs-protocol.md の 4.1） */
#define HOSTFS_CMD_RESET       0x01
#define HOSTFS_CMD_GET_VERSION 0x02
#define HOSTFS_CMD_OPEN        0x03
#define HOSTFS_CMD_CLOSE       0x04
#define HOSTFS_CMD_READ        0x05
#define HOSTFS_CMD_WRITE       0x06
#define HOSTFS_CMD_STAT        0x08
#define HOSTFS_CMD_UNLINK      0x09
#define HOSTFS_CMD_MKDIR       0x0B
#define HOSTFS_CMD_OPENDIR     0x0D
#define HOSTFS_CMD_READDIR     0x0E
#define HOSTFS_CMD_CLOSEDIR    0x0F

#define HOSTFS_PROTOCOL_VERSION 1   /* この BIOS が話せるプロトコルの版 */
#define HOSTFS_HANDLE_MAX       15  /* ハンドルは 0〜15 */
#define HOSTFS_CHUNK            256 /* 1 回の READ・WRITE の最大の長さ */
#define HOSTFS_RECORD_HEAD      5   /* STAT と READDIR の記録の先頭（種類 1 B と大きさ 4 B） */

#endif
