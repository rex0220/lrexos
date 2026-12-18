/* SPDX-License-Identifier: MIT */
/*
 * Z80-Lens の BIOS: ボードの情報と、LED・DIP スイッチ。docs/bios.md の 3 章・5 章。
 *
 * ボードと CPU の名前は、ここだけに書く（共通の部分には書かない。docs/architecture.md の 3.7）。
 */
#include <lrexos/bios.h>

#include "board.h"

static __sfr __at(PORT_LED) led_port;
static __sfr __at(PORT_DIP) dip_port;

static const bios_info_t info = {
    "Z80-Lens", /* board */
    "Z80",      /* cpu */
    "z80",      /* machine */
    "HostFS",   /* storage */
    64,         /* memory_kib */
};

const bios_info_t *bios_info(void)
{
    return &info;
}

void bios_led_write(uint8_t value)
{
    led_port = value;
}

uint8_t bios_dip_read(void)
{
    return dip_port;
}
