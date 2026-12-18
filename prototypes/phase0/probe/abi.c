#include <stdint.h>
extern void ext(void);
extern int16_t ext2(int16_t a, int16_t b);
/* 呼び出しをまたいで値を持つ関数（どのレジスタを守るか） */
int16_t keep(int16_t a, int16_t b, int16_t c, int16_t d) {
    int16_t x = a * 3, y = b ^ c, z = c + d, w = a - d;
    ext();
    return x + y + z + w + ext2(x, y);
}
int main(int argc, char **argv) { return argc + (int)argv[0][0]; }
/* ポートの入出力（BSP だけで使う書き方） */
__sfr __at(0x40) hostfs_cmd;
__sfr __at(0x42) hostfs_data;
uint8_t port_rw(uint8_t v) { hostfs_cmd = v; return hostfs_data; }
/* 割り込み・呼び出しの入口に使う書き方 */
void naked_entry(void) __naked { __asm__("rst 0x08\n ret"); }
int16_t pres(int16_t a) __preserves_regs(b, c, iyl, iyh) { return a + 1; }
