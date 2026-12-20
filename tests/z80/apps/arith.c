/* SPDX-License-Identifier: MIT */
/*
 * 確認用のアプリ: SDCC が乗除算に呼ぶ補助関数を、C の式から使う（docs/abi-z80.md の 7 章・10 章。AB-06）。
 *
 * 入力の組の表（*_pairs）から、16 種類の式の結果を、結果の表（res_*）に置く。どの式がどの補助関数を呼ぶかは、
 * abi-z80.md の 7.1 の表のとおり（テストが .noi に 16 個の記号があることを確かめる）。
 * tests/z80/abi.test.ts が、動かした後に、入力と結果を .noi の記号の番地で読み、C の決まり（int に広げて計算し、
 * 割り算は 0 の方へ切り捨てる）で計算した値と比べる。0 で割る組と、-32768 / -1 の組は置かない（C では決まって
 * いない）。0 で割る場合は、テストが補助関数を直接呼んで、戻ることだけを確かめる。
 */
#include <lrexos.h>

#define PAIRS 12

/* 16 ビット（int）: 左、右 */
const int16_t int_pairs[PAIRS][2] = {
    {0, 1},           {1, 1},          {7, 2},          {-7, 2},     {7, -2},          {-7, -2},
    {32767, 1},       {-32767, -1},    {-32768, 1},     {-32768, 2}, {1000, -300},     {12345, 123},
};
/* 16 ビット（unsigned int） */
const uint16_t uint_pairs[PAIRS][2] = {
    {0, 1},       {1, 1},       {7, 2},       {65535, 1}, {65535, 2},      {65535, 65535},
    {32768, 3},   {65534, 32769}, {40000, 300}, {255, 256}, {0x8001, 0x8000}, {12345, 10},
};
/* 8 ビット（signed char どうし） */
const int8_t schar_pairs[PAIRS][2] = {
    {0, 1},     {1, 1},   {7, 2},     {-7, 2},      {7, -2},    {-7, -2},
    {127, 1},   {-128, -1}, {-128, 1}, {-128, -128}, {127, -128}, {100, 3},
};
/* 8 ビット（unsigned char どうし） */
const uint8_t uchar_pairs[PAIRS][2] = {
    {0, 1}, {1, 1}, {7, 2}, {255, 1}, {255, 2}, {255, 255}, {128, 3}, {254, 129}, {200, 7}, {16, 16}, {129, 128}, {100, 10},
};
/* 8 ビット（signed char と unsigned char） */
const int8_t  su_left[PAIRS]  = {0, 1, 7, -7, -128, -128, 127, -1, -1, -100, 100, -128};
const uint8_t su_right[PAIRS] = {1, 1, 2, 2, 255, 1, 255, 255, 1, 7, 7, 128};
/* 8 ビット（unsigned char と signed char） */
const uint8_t us_left[PAIRS]  = {0, 1, 7, 7, 255, 255, 128, 200, 0, 100, 255, 128};
const int8_t  us_right[PAIRS] = {1, 1, 2, -2, -1, 1, -128, -1, -128, -7, 127, -127};

int16_t  res_mulint[PAIRS];
uint16_t res_divuint[PAIRS];
uint16_t res_moduint[PAIRS];
int16_t  res_divsint[PAIRS];
int16_t  res_modsint[PAIRS];
int16_t  res_mulschar[PAIRS];
int16_t  res_mulsuchar[PAIRS];
int16_t  res_muluschar[PAIRS];
int16_t  res_divuchar[PAIRS];
int16_t  res_divschar[PAIRS];
int16_t  res_divsuchar[PAIRS];
int16_t  res_divuschar[PAIRS];
int16_t  res_moduchar[PAIRS];
int16_t  res_modschar[PAIRS];
int16_t  res_modsuchar[PAIRS];
int16_t  res_moduschar[PAIRS];
uint8_t  res_done;

int main(void)
{
    uint8_t i;
    for (i = 0; i < PAIRS; i++) {
        /* 符号付きの掛け算はあふれると決まっていないので、符号なしで掛ける（同じ __mulint を呼ぶ） */
        res_mulint[i]  = (int16_t)((uint16_t)int_pairs[i][0] * (uint16_t)int_pairs[i][1]);
        res_divsint[i] = (int16_t)(int_pairs[i][0] / int_pairs[i][1]);
        res_modsint[i] = (int16_t)(int_pairs[i][0] % int_pairs[i][1]);
        res_divuint[i] = (uint16_t)(uint_pairs[i][0] / uint_pairs[i][1]);
        res_moduint[i] = (uint16_t)(uint_pairs[i][0] % uint_pairs[i][1]);

        res_mulschar[i]  = (int16_t)(schar_pairs[i][0] * schar_pairs[i][1]);
        res_mulsuchar[i] = (int16_t)(su_left[i] * su_right[i]);
        res_muluschar[i] = (int16_t)(us_left[i] * us_right[i]);

        res_divuchar[i]  = (int16_t)(uchar_pairs[i][0] / uchar_pairs[i][1]);
        res_divschar[i]  = (int16_t)(schar_pairs[i][0] / schar_pairs[i][1]);
        res_divsuchar[i] = (int16_t)(su_left[i] / su_right[i]);
        res_divuschar[i] = (int16_t)(us_left[i] / us_right[i]);

        res_moduchar[i]  = (int16_t)(uchar_pairs[i][0] % uchar_pairs[i][1]);
        res_modschar[i]  = (int16_t)(schar_pairs[i][0] % schar_pairs[i][1]);
        res_modsuchar[i] = (int16_t)(su_left[i] % su_right[i]);
        res_moduschar[i] = (int16_t)(us_left[i] % us_right[i]);
    }
    res_done = 1;
    return 0;
}
