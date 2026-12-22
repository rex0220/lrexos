/* SPDX-License-Identifier: MIT */
/*
 * primes: 素数を、小さい順に 1 行に 1 つずつ出す（要件 8.3。docs/syscall.md の SC-34、SC-38）。
 *
 *   lrex:/$ primes 10
 *   2
 *   3
 *   5
 *   7
 *   lrex:/$ primes 1000 | wc
 *       168     168     643
 *
 * 見どころ: 引数を数として読む。標準出力に書くだけなので、パイプ（|）とファイル（>）にも、そのまま使える。
 * - 上限（その数を含む）は 0〜32767。引数が無ければ 100。
 * - 見つけるたびに書くので、すぐに出始め、計算の途中でも Ctrl-C が効く（write を呼ぶたびに、OS が見る）。
 */
#include <lrexos.h>
#include <stdlib.h>

#define STDOUT_FD 1
#define LIMIT_MAX 32767u /* ここまでなら、16 ビットの unsigned int で、下の計算があふれない */

/* number（2 以上）が素数なら 1、ほかは 0。2 と、3 からの奇数で割ってみる */
static int is_prime(unsigned int number)
{
    unsigned int divisor = 3;
    if (number % 2 == 0) {
        return number == 2;
    }
    while (divisor * divisor <= number) { /* 2 つの数の積なら、小さいほうは、2 乗しても number を超えない */
        if (number % divisor == 0) {
            return 0;
        }
        divisor += 2;
    }
    return 1;
}

/* 2 から limit までの素数を標準出力に書く。0 か、負のエラー番号を返す */
static int print_primes(unsigned int limit)
{
    unsigned int number = 2;
    int          result = 0;
    while (result == 0 && number <= limit) {
        if (is_prime(number)) {
            char line[12]; /* 数と LF */
            int  length = lrx_format_dec(line, number);
            line[length] = '\n';
            result = lrx_write_all(STDOUT_FD, line, (size_t)length + 1);
        }
        number++;
    }
    return result;
}

int main(int argc, char **argv)
{
    unsigned int limit  = 100;
    int          result = 0;
    if (argc > 2) {
        result = -EINVAL;
    } else if (argc == 2) {
        result = lrx_parse_dec(argv[1], LIMIT_MAX, &limit);
    }
    if (result == 0) {
        result = print_primes(limit);
    }
    if (result < 0) {
        lrx_perror("primes", result);
        return EXIT_FAILURE;
    }
    return EXIT_SUCCESS;
}
