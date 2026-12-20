/* SPDX-License-Identifier: MIT */
/*
 * lrx_parse_dec（docs/syscall.md の 7.2、SC-23）。s が 10 進の数字だけの 1 文字以上の文字列で、値が max 以下なら、
 * 値を *value に入れて 0 を返す。
 *
 * - 空、数字でない文字（符号・空白を含む）、max を超える値は、*value を変えずに -EINVAL を返す。上の桁の 0 は認める。
 * - 6,553 を超えたら止める判定は、unsigned int が 16 ビットの Z80 でだけ効く（32 ビットのホストでは、無くても
 *   あふれない）。Z80 では head の -n の値で確かめる（tests/z80/text-commands.test.ts）。
 * - 値は unsigned int に持ち、桁ごとに max を超えたら止める。max は 65,535 以下なので（SC-23）、値が 6,553 を
 *   超えたら、× 10 の前に止める（× 10 が 65,540 以上で max を超える）。× 10 の結果は 65,530 以下で、16 ビットで
 *   あふれない。足す数字は、max から引いた残りと比べる（足してあふれる前に止める）。
 * - × 10 は、3 ビットと 1 ビットずらした値の和で求める（乗算の補助関数を呼ばない。docs/abi-z80.md AB-06）。
 */
#include <lrexos.h>

#define TENTH 6553u /* 65,535 ÷ 10 の商 */

int lrx_parse_dec(const char *s, unsigned int max, unsigned int *value)
{
    unsigned int number = 0;
    do { /* 空の文字列は、最初の NUL が数字でないので、ここで -EINVAL になる */
        unsigned char digit = (unsigned char)(*s - '0');
        if (digit > 9 || number > TENTH) {
            return -EINVAL;
        }
        number = (number << 3) + (number << 1);
        if (number > max || digit > max - number) {
            return -EINVAL;
        }
        number += digit;
    } while (*++s != '\0');
    *value = number;
    return 0;
}
