/* SPDX-License-Identifier: MIT */
/*
 * シェルの行の解析のテスト（shell/parse.c）。docs/architecture.md の 3.2「行の解析」、AD-18、AD-24。
 * 要件 SH-02（引数・引用符・段の区切り）、SH-03（リダイレクトの書き方）、SH-07（パイプの書き方）、
 * MEM-05（引数は、すべての段で 16 個まで）、ERR-05（誤りが重なったときに、どれを出すか）。
 */
#include "../../shell/shell.h"
#include "test.h"

static char            line[K_LINE_MAX + 1];
static shell_command_t command;

static uint8_t parse(const char *text)
{
    size_t length = strlen(text);
    if (length > K_LINE_MAX) {
        printf("test_parse: the line is too long\n");
        return 255;
    }
    memset(line, '#', sizeof line);
    memcpy(line, text, length + 1);
    memset(&command, 0x55, sizeof command);
    return parse_line(line, &command);
}

/* 引数が、行の中を指していること */
static int inside_line(const char *p)
{
    return p >= line && p < line + sizeof line;
}

#define CHECK_ARG(index, expected)                                              \
    do {                                                                        \
        CHECK(inside_line(command.argv[index]));                                \
        CHECK(strcmp(command.argv[index], expected) == 0);                      \
    } while (0)

#define CHECK_NAME(pointer, expected)                                           \
    do {                                                                        \
        CHECK((pointer) != 0 && inside_line(pointer));                          \
        CHECK((pointer) != 0 && strcmp((pointer), expected) == 0);              \
    } while (0)

/* ---- 引数（要件 SH-02）---- */

TEST(empty_line_has_no_arguments)
{
    CHECK_INT(parse(""), PARSE_OK);
    CHECK_INT(command.argc, 0);
    CHECK_INT(command.stages, 1);
    CHECK(command.argv[0] == 0);
    CHECK(command.input == 0);
    CHECK(command.output == 0);
    CHECK_INT(command.append, 0);
}

TEST(blank_line_has_no_arguments)
{
    CHECK_INT(parse("  \t \t  "), PARSE_OK);
    CHECK_INT(command.argc, 0);
    CHECK(command.argv[0] == 0);
}

TEST(words_are_separated_by_spaces_and_tabs)
{
    CHECK_INT(parse("echo a\tb  \t c"), PARSE_OK);
    CHECK_INT(command.argc, 4);
    CHECK_INT(command.stages, 1);
    CHECK_INT(command.stage_start[0], 0);
    CHECK_ARG(0, "echo");
    CHECK_ARG(1, "a");
    CHECK_ARG(2, "b");
    CHECK_ARG(3, "c");
    CHECK(command.argv[4] == 0);
    CHECK(command.input == 0);
    CHECK(command.output == 0);
}

TEST(leading_and_trailing_blanks_are_ignored)
{
    CHECK_INT(parse(" \t help \t"), PARSE_OK);
    CHECK_INT(command.argc, 1);
    CHECK_ARG(0, "help");
}

TEST(double_and_single_quotes_keep_blanks)
{
    CHECK_INT(parse("echo \"a  b\" 'c\td'"), PARSE_OK);
    CHECK_INT(command.argc, 3);
    CHECK_ARG(1, "a  b");
    CHECK_ARG(2, "c\td");
}

TEST(quotes_can_be_a_part_of_a_word)
{
    CHECK_INT(parse("a\"b c\"d \"x\"'y'z"), PARSE_OK);
    CHECK_INT(command.argc, 2);
    CHECK_ARG(0, "ab cd");
    CHECK_ARG(1, "xyz");
}

TEST(empty_quotes_make_an_empty_argument)
{
    CHECK_INT(parse("echo \"\" '' a"), PARSE_OK);
    CHECK_INT(command.argc, 4);
    CHECK_ARG(1, "");
    CHECK_ARG(2, "");
    CHECK_ARG(3, "a");
}

TEST(the_other_quote_is_a_plain_character_inside_quotes)
{
    CHECK_INT(parse("echo \"it's\" 'say \"hi\"'"), PARSE_OK);
    CHECK_INT(command.argc, 3);
    CHECK_ARG(1, "it's");
    CHECK_ARG(2, "say \"hi\"");
}

TEST(nothing_is_escaped_or_expanded)
{
    /* バックスラッシュ・$・* は、ただの文字。引用符の中の \" は、\ の後で閉じる */
    CHECK_INT(parse("echo a\\ b $HOME *.c \"x\\\" y"), PARSE_OK);
    CHECK_INT(command.argc, 7);
    CHECK_ARG(1, "a\\");
    CHECK_ARG(2, "b");
    CHECK_ARG(3, "$HOME");
    CHECK_ARG(4, "*.c");
    CHECK_ARG(5, "x\\");
    CHECK_ARG(6, "y");
}

TEST(high_bytes_are_plain_characters)
{
    CHECK_INT(parse("echo \xE3\x81\x82 \x80\xFF"), PARSE_OK);
    CHECK_INT(command.argc, 3);
    CHECK_ARG(1, "\xE3\x81\x82");
    CHECK_ARG(2, "\x80\xFF");
}

/* ---- リダイレクト（要件 SH-03）---- */

TEST(output_redirection)
{
    CHECK_INT(parse("echo a > out.txt"), PARSE_OK);
    CHECK_INT(command.argc, 2);
    CHECK_ARG(0, "echo");
    CHECK_ARG(1, "a");
    CHECK(command.argv[2] == 0);
    CHECK(command.input == 0);
    CHECK_NAME(command.output, "out.txt");
    CHECK_INT(command.append, 0);
}

TEST(append_redirection)
{
    CHECK_INT(parse("echo a >> out.txt"), PARSE_OK);
    CHECK_INT(command.argc, 2);
    CHECK_NAME(command.output, "out.txt");
    CHECK_INT(command.append, 1);
}

TEST(input_redirection)
{
    CHECK_INT(parse("cat < in.txt"), PARSE_OK);
    CHECK_INT(command.argc, 1);
    CHECK_NAME(command.input, "in.txt");
    CHECK(command.output == 0);
    CHECK_INT(command.append, 0);
}

TEST(blanks_around_the_symbol_are_optional)
{
    CHECK_INT(parse("echo a>b"), PARSE_OK);
    CHECK_INT(command.argc, 2);
    CHECK_ARG(0, "echo");
    CHECK_ARG(1, "a");
    CHECK_NAME(command.output, "b");

    CHECK_INT(parse("echo a>>b"), PARSE_OK);
    CHECK_INT(command.argc, 2);
    CHECK_ARG(1, "a");
    CHECK_NAME(command.output, "b");
    CHECK_INT(command.append, 1);

    CHECK_INT(parse("cat<in>out"), PARSE_OK);
    CHECK_INT(command.argc, 1);
    CHECK_ARG(0, "cat");
    CHECK_NAME(command.input, "in");
    CHECK_NAME(command.output, "out");

    CHECK_INT(parse("\"a\"<\"b\">>\"c\""), PARSE_OK);
    CHECK_INT(command.argc, 1);
    CHECK_ARG(0, "a");
    CHECK_NAME(command.input, "b");
    CHECK_NAME(command.output, "c");
    CHECK_INT(command.append, 1);
}

TEST(input_and_output_together_in_any_order)
{
    CHECK_INT(parse("cat > out < in"), PARSE_OK);
    CHECK_INT(command.argc, 1);
    CHECK_NAME(command.input, "in");
    CHECK_NAME(command.output, "out");
    CHECK_INT(command.append, 0);
}

TEST(redirection_may_come_anywhere_in_the_line)
{
    CHECK_INT(parse("> out echo a < in b"), PARSE_OK);
    CHECK_INT(command.argc, 3);
    CHECK_ARG(0, "echo");
    CHECK_ARG(1, "a");
    CHECK_ARG(2, "b");
    CHECK(command.argv[3] == 0);
    CHECK_NAME(command.input, "in");
    CHECK_NAME(command.output, "out");
}

TEST(symbols_inside_quotes_are_plain_characters)
{
    CHECK_INT(parse("echo \"a > b\" 'c<d' e\">>\"f"), PARSE_OK);
    CHECK_INT(command.argc, 4);
    CHECK_ARG(1, "a > b");
    CHECK_ARG(2, "c<d");
    CHECK_ARG(3, "e>>f");
    CHECK(command.input == 0);
    CHECK(command.output == 0);
}

TEST(file_name_may_be_quoted)
{
    CHECK_INT(parse("echo a > \"my file\"'.txt'"), PARSE_OK);
    CHECK_INT(command.argc, 2);
    CHECK_NAME(command.output, "my file.txt");
}

TEST(empty_file_name_is_not_a_line_error)
{
    /* 開くときに ENOENT になる（空のパス） */
    CHECK_INT(parse("echo a > \"\""), PARSE_OK);
    CHECK_INT(command.argc, 2);
    CHECK_NAME(command.output, "");
}

TEST(stderr_redirection_is_not_supported)
{
    /* 2>f は、引数 2 と > f */
    CHECK_INT(parse("cmd 2>f"), PARSE_OK);
    CHECK_INT(command.argc, 2);
    CHECK_ARG(1, "2");
    CHECK_NAME(command.output, "f");
}

/* ---- 上限（要件 MEM-05）---- */

TEST(sixteen_arguments_are_accepted)
{
    CHECK_INT(parse("0 1 2 3 4 5 6 7 8 9 a b c d e f"), PARSE_OK);
    CHECK_INT(command.argc, 16);
    CHECK_ARG(0, "0");
    CHECK_ARG(15, "f");
    CHECK(command.argv[16] == 0);
}

TEST(seventeen_arguments_are_rejected)
{
    CHECK_INT(parse("0 1 2 3 4 5 6 7 8 9 a b c d e f g"), PARSE_TOO_MANY_ARGUMENTS);
}

TEST(file_names_are_not_counted_as_arguments)
{
    CHECK_INT(parse("0 1 2 3 4 5 6 7 8 9 a b c d e f < in > out"), PARSE_OK);
    CHECK_INT(command.argc, 16);
    CHECK_NAME(command.input, "in");
    CHECK_NAME(command.output, "out");
}

TEST(longest_line_as_one_argument)
{
    char text[K_LINE_MAX + 1];
    memset(text, 'x', K_LINE_MAX);
    text[K_LINE_MAX] = '\0';
    CHECK_INT(parse(text), PARSE_OK);
    CHECK_INT(command.argc, 1);
    CHECK_INT(strlen(command.argv[0]), K_LINE_MAX);
}

TEST(longest_line_as_one_quoted_argument)
{
    char text[K_LINE_MAX + 1];
    memset(text, ' ', K_LINE_MAX);
    text[0] = '"';
    text[K_LINE_MAX - 1] = '"';
    text[K_LINE_MAX] = '\0';
    CHECK_INT(parse(text), PARSE_OK);
    CHECK_INT(command.argc, 1);
    CHECK_INT(strlen(command.argv[0]), K_LINE_MAX - 2);
}

TEST(longest_line_of_short_words)
{
    /* 「a 」を並べた 127 文字は 64 語: 17 個目で断る */
    char   text[K_LINE_MAX + 1];
    size_t index;
    for (index = 0; index < K_LINE_MAX; index++) {
        text[index] = (index % 2 == 0) ? 'a' : ' ';
    }
    text[K_LINE_MAX] = '\0';
    CHECK_INT(parse(text), PARSE_TOO_MANY_ARGUMENTS);
}

/* ---- 行の誤り（要件 SH-02、SH-03）---- */

TEST(unterminated_quote)
{
    CHECK_INT(parse("echo \"abc"), PARSE_UNTERMINATED_QUOTE);
    CHECK_INT(parse("echo 'abc"), PARSE_UNTERMINATED_QUOTE);
    CHECK_INT(parse("\""), PARSE_UNTERMINATED_QUOTE);
    CHECK_INT(parse("echo a\"b"), PARSE_UNTERMINATED_QUOTE);
    CHECK_INT(parse("echo \"a'"), PARSE_UNTERMINATED_QUOTE); /* もう一方の引用符では閉じない */
    CHECK_INT(parse("echo \"a\" \"b"), PARSE_UNTERMINATED_QUOTE);
    CHECK_INT(parse("echo > \"f"), PARSE_UNTERMINATED_QUOTE);
}

TEST(too_many_redirections)
{
    CHECK_INT(parse("cat < a < b"), PARSE_TOO_MANY_REDIRECTIONS);
    CHECK_INT(parse("echo > a > b"), PARSE_TOO_MANY_REDIRECTIONS);
    CHECK_INT(parse("echo > a >> b"), PARSE_TOO_MANY_REDIRECTIONS);
    CHECK_INT(parse("echo >> a > b"), PARSE_TOO_MANY_REDIRECTIONS);
    CHECK_INT(parse("echo a>b>c"), PARSE_TOO_MANY_REDIRECTIONS);
    CHECK_INT(parse("cat < \"\" < b"), PARSE_TOO_MANY_REDIRECTIONS); /* 空の名前も、1 つに数える */
}

TEST(missing_file_name)
{
    CHECK_INT(parse("echo a >"), PARSE_MISSING_FILE_NAME);
    CHECK_INT(parse("echo a > \t "), PARSE_MISSING_FILE_NAME);
    CHECK_INT(parse("echo a >>"), PARSE_MISSING_FILE_NAME);
    CHECK_INT(parse("cat <"), PARSE_MISSING_FILE_NAME);
    CHECK_INT(parse("cat <<x"), PARSE_MISSING_FILE_NAME);
    CHECK_INT(parse("cat >>> x"), PARSE_MISSING_FILE_NAME);
    CHECK_INT(parse("cat > > x"), PARSE_MISSING_FILE_NAME);
    CHECK_INT(parse("cat >< x"), PARSE_MISSING_FILE_NAME);
    CHECK_INT(parse("cat < > x"), PARSE_MISSING_FILE_NAME);
    CHECK_INT(parse(">"), PARSE_MISSING_FILE_NAME);
}

TEST(missing_command)
{
    CHECK_INT(parse("> out"), PARSE_MISSING_COMMAND);
    CHECK_INT(parse("  >> out  "), PARSE_MISSING_COMMAND);
    CHECK_INT(parse("< in"), PARSE_MISSING_COMMAND);
    CHECK_INT(parse("< in > out"), PARSE_MISSING_COMMAND);
    CHECK_INT(parse("\"\" > out"), PARSE_OK); /* 空の名前のコマンドは、行の誤りではない */
    CHECK_INT(command.argc, 1);
}

/* ---- 誤りが重なったとき: 左から読んで、最初に確かになったもの（要件 ERR-05）---- */

TEST(the_leftmost_error_wins)
{
    /* 2 つ目の < が先。その後ろの、閉じていない引用符は読まない */
    CHECK_INT(parse("cat < a < \"b"), PARSE_TOO_MANY_REDIRECTIONS);
    /* 2 つ目の < が先。その後ろの、名前の無さは見ない */
    CHECK_INT(parse("cat < a <"), PARSE_TOO_MANY_REDIRECTIONS);
    /* > は引用符の中 */
    CHECK_INT(parse("echo \"a > b"), PARSE_UNTERMINATED_QUOTE);
    CHECK_INT(parse("echo \"a > > b"), PARSE_UNTERMINATED_QUOTE);
    /* 17 個目の引数の始めが先。その中の、閉じていない引用符は読まない */
    CHECK_INT(parse("0 1 2 3 4 5 6 7 8 9 a b c d e f \"g"), PARSE_TOO_MANY_ARGUMENTS);
    /* 17 個目の引数が先。その後ろのリダイレクトの誤りは見ない */
    CHECK_INT(parse("0 1 2 3 4 5 6 7 8 9 a b c d e f g > > x"), PARSE_TOO_MANY_ARGUMENTS);
    /* 名前の無さが先。17 個目の引数は、その後ろ */
    CHECK_INT(parse("0 1 2 3 4 5 6 7 8 9 a b c d e f > > g h"), PARSE_MISSING_FILE_NAME);
    /* 引用符が先（16 個目の中）。17 個目は無い */
    CHECK_INT(parse("0 1 2 3 4 5 6 7 8 9 a b c d e \"f g"), PARSE_UNTERMINATED_QUOTE);
    /* コマンドの無さは、行の終わりで、ほかの誤りが無いときだけ */
    CHECK_INT(parse("> out \"x"), PARSE_UNTERMINATED_QUOTE);
    CHECK_INT(parse("> out >"), PARSE_TOO_MANY_REDIRECTIONS);
    CHECK_INT(parse("> out <"), PARSE_MISSING_FILE_NAME);
    /*
     * 同じ位置で 2 つの誤りが確かになる場合（AD-18）: リダイレクトの名前を待っているときに別の記号が現れたら、
     * その記号の重複を調べる前に、名前の無さとする（最後の記号は、向きの重複でもある）。
     */
    CHECK_INT(parse("cat > a < > b"), PARSE_MISSING_FILE_NAME);
    CHECK_INT(parse("cat < a > < b"), PARSE_MISSING_FILE_NAME);
    CHECK_INT(parse("cat > a < >> b"), PARSE_MISSING_FILE_NAME);
}

/* ---- パイプ（要件 SH-02、SH-07。AD-24）---- */

TEST(pipe_splits_stages)
{
    /* 段の数と始まり。引数の配列は 1 つで、段の境に NULL を置かない */
    CHECK_INT(parse("ls -1 / | grep a | wc"), PARSE_OK);
    CHECK_INT(command.argc, 6);
    CHECK_INT(command.stages, 3);
    CHECK_INT(command.stage_start[0], 0);
    CHECK_INT(command.stage_start[1], 3);
    CHECK_INT(command.stage_start[2], 5);
    CHECK_ARG(0, "ls");
    CHECK_ARG(2, "/");
    CHECK_ARG(3, "grep");
    CHECK_ARG(4, "a");
    CHECK_ARG(5, "wc");
    CHECK(command.argv[6] == 0);
    CHECK(command.input == 0);
    CHECK(command.output == 0);
}

TEST(pipe_cuts_words_without_blanks)
{
    CHECK_INT(parse("ls|cat"), PARSE_OK);
    CHECK_INT(command.stages, 2);
    CHECK_ARG(0, "ls");
    CHECK_ARG(1, "cat");
    CHECK_INT(parse("echo a|b|c"), PARSE_OK);
    CHECK_INT(command.stages, 3);
    CHECK_INT(command.argc, 4);
    CHECK_INT(command.stage_start[1], 2);
    CHECK_INT(command.stage_start[2], 3);
    CHECK_ARG(1, "a");
    CHECK_ARG(2, "b");
    CHECK_ARG(3, "c");
}

TEST(pipe_inside_quotes_is_a_plain_character)
{
    CHECK_INT(parse("echo \"a | b\" 'c|d' e\"|\"f"), PARSE_OK);
    CHECK_INT(command.stages, 1);
    CHECK_INT(command.argc, 4);
    CHECK_ARG(1, "a | b");
    CHECK_ARG(2, "c|d");
    CHECK_ARG(3, "e|f");
}

TEST(pipe_with_redirections_at_the_ends)
{
    /* < は最初の段、>・>> は最後の段に書ける（SH-07） */
    CHECK_INT(parse("cat < in | sort | cat >> out"), PARSE_OK);
    CHECK_INT(command.stages, 3);
    CHECK_INT(command.argc, 3);
    CHECK_NAME(command.input, "in");
    CHECK_NAME(command.output, "out");
    CHECK_INT(command.append, 1);
    CHECK_INT(parse("< in cat|> out cat"), PARSE_OK);
    CHECK_INT(command.stages, 2);
    CHECK_INT(command.stage_start[1], 1);
    CHECK_NAME(command.input, "in");
    CHECK_NAME(command.output, "out");
}

TEST(sixteen_stages)
{
    /* 16 段（引数は合わせて 16 個）は通る。17 段目は、引数か、コマンドの無さで誤り */
    CHECK_INT(parse("a|b|c|d|e|f|g|h|i|j|k|l|m|n|o|p"), PARSE_OK);
    CHECK_INT(command.stages, 16);
    CHECK_INT(command.argc, 16);
    CHECK_INT(command.stage_start[15], 15);
    CHECK_ARG(15, "p");
    CHECK(command.argv[16] == 0);
    CHECK_INT(parse("a|b|c|d|e|f|g|h|i|j|k|l|m|n|o|p|q"), PARSE_TOO_MANY_ARGUMENTS);
    CHECK_INT(parse("a|b|c|d|e|f|g|h|i|j|k|l|m|n|o|p|"), PARSE_MISSING_COMMAND);
    CHECK_INT(parse("a|b|c|d|e|f|g|h|i|j|k|l|m|n|o|p||"), PARSE_MISSING_COMMAND);
    CHECK_INT(parse("a|b|c|d|e|f|g|h|i|j|k|l|m|n|o|p| < f"), PARSE_TOO_MANY_REDIRECTIONS);
    CHECK_INT(parse("a|b|c|d|e|f|g|h|i|j|k|l|m|n|o|p| > f"), PARSE_MISSING_COMMAND);
}

TEST(seventeen_arguments_over_all_stages)
{
    /* 引数の上限は、すべての段の合計（MEM-05）。17 個目の始めで誤り */
    CHECK_INT(parse("echo 1 2 3 4 5 6 | cat 8 9 a b c d e f"), PARSE_OK);
    CHECK_INT(command.argc, 16);
    CHECK_INT(command.stage_start[1], 7);
    CHECK_INT(parse("echo 1 2 3 4 5 6 | cat 8 9 a b c d e f g"), PARSE_TOO_MANY_ARGUMENTS);
    CHECK_INT(parse("echo 1 2 3 4 5 6 | cat 8 9 a b c d e f | x"), PARSE_TOO_MANY_ARGUMENTS);
}

TEST(pipe_counts_as_a_redirection)
{
    /* | は、前の段の出力と、次の段の入力のリダイレクト（AD-24） */
    CHECK_INT(parse("a | b < f"), PARSE_TOO_MANY_REDIRECTIONS);
    CHECK_INT(parse("a > f | b"), PARSE_TOO_MANY_REDIRECTIONS);
    CHECK_INT(parse("a >> f | b"), PARSE_TOO_MANY_REDIRECTIONS);
    CHECK_INT(parse("a | b | c < f"), PARSE_TOO_MANY_REDIRECTIONS);
    CHECK_INT(parse("a | b > f | c"), PARSE_TOO_MANY_REDIRECTIONS);
    CHECK_INT(parse("a < f | b"), PARSE_OK);
    CHECK_INT(parse("a | b > f"), PARSE_OK);
    CHECK_INT(parse("a | b >> f"), PARSE_OK);
    CHECK_INT(parse("a|<f b"), PARSE_TOO_MANY_REDIRECTIONS);
}

TEST(stage_without_a_command)
{
    /* コマンドの無い段は、その段の終わり（| か行の終わり）で missing command */
    CHECK_INT(parse("| b"), PARSE_MISSING_COMMAND);
    CHECK_INT(parse("|"), PARSE_MISSING_COMMAND);
    CHECK_INT(parse("a || b"), PARSE_MISSING_COMMAND);
    CHECK_INT(parse("a |"), PARSE_MISSING_COMMAND);
    CHECK_INT(parse("a | "), PARSE_MISSING_COMMAND);
    CHECK_INT(parse("a | | b"), PARSE_MISSING_COMMAND);
    CHECK_INT(parse("< f | b"), PARSE_MISSING_COMMAND);
    CHECK_INT(parse("a | > f"), PARSE_MISSING_COMMAND);
    CHECK_INT(parse("a | '' "), PARSE_OK); /* 空の名前のコマンドは、行の誤りではない */
    CHECK_INT(command.stages, 2);
}

TEST(pipe_errors_at_the_same_position)
{
    /* 名前の無さ → コマンドの無さ → リダイレクトの重複の順（AD-18、AD-24） */
    CHECK_INT(parse("cat > | b"), PARSE_MISSING_FILE_NAME);
    CHECK_INT(parse("cat < | b"), PARSE_MISSING_FILE_NAME);
    CHECK_INT(parse("cat >|b"), PARSE_MISSING_FILE_NAME);
    CHECK_INT(parse("> f | b"), PARSE_MISSING_COMMAND);
    CHECK_INT(parse(">> f || b"), PARSE_MISSING_COMMAND);
    /* 左から読んで最初のもの */
    CHECK_INT(parse("a | b < f \"x"), PARSE_TOO_MANY_REDIRECTIONS);
    CHECK_INT(parse("a \"| b"), PARSE_UNTERMINATED_QUOTE);
    CHECK_INT(parse("a > f | \"x"), PARSE_TOO_MANY_REDIRECTIONS);
    CHECK_INT(parse("| \"x"), PARSE_MISSING_COMMAND);
    CHECK_INT(parse("a | b \"x"), PARSE_UNTERMINATED_QUOTE);
    CHECK_INT(parse("a | b >"), PARSE_MISSING_FILE_NAME);
}

/* ---- 文（AD-18 の表）---- */

TEST(error_texts)
{
    CHECK(strcmp(parse_error_text(PARSE_TOO_MANY_ARGUMENTS), "too many arguments") == 0);
    CHECK(strcmp(parse_error_text(PARSE_TOO_MANY_REDIRECTIONS), "too many redirections") == 0);
    CHECK(strcmp(parse_error_text(PARSE_MISSING_FILE_NAME), "missing file name") == 0);
    CHECK(strcmp(parse_error_text(PARSE_UNTERMINATED_QUOTE), "unterminated quote") == 0);
    CHECK(strcmp(parse_error_text(PARSE_MISSING_COMMAND), "missing command") == 0);
}

int main(void)
{
    RUN(empty_line_has_no_arguments);
    RUN(blank_line_has_no_arguments);
    RUN(words_are_separated_by_spaces_and_tabs);
    RUN(leading_and_trailing_blanks_are_ignored);
    RUN(double_and_single_quotes_keep_blanks);
    RUN(quotes_can_be_a_part_of_a_word);
    RUN(empty_quotes_make_an_empty_argument);
    RUN(the_other_quote_is_a_plain_character_inside_quotes);
    RUN(nothing_is_escaped_or_expanded);
    RUN(high_bytes_are_plain_characters);
    RUN(output_redirection);
    RUN(append_redirection);
    RUN(input_redirection);
    RUN(blanks_around_the_symbol_are_optional);
    RUN(input_and_output_together_in_any_order);
    RUN(redirection_may_come_anywhere_in_the_line);
    RUN(symbols_inside_quotes_are_plain_characters);
    RUN(file_name_may_be_quoted);
    RUN(empty_file_name_is_not_a_line_error);
    RUN(stderr_redirection_is_not_supported);
    RUN(sixteen_arguments_are_accepted);
    RUN(seventeen_arguments_are_rejected);
    RUN(file_names_are_not_counted_as_arguments);
    RUN(longest_line_as_one_argument);
    RUN(longest_line_as_one_quoted_argument);
    RUN(longest_line_of_short_words);
    RUN(unterminated_quote);
    RUN(too_many_redirections);
    RUN(missing_file_name);
    RUN(missing_command);
    RUN(the_leftmost_error_wins);
    RUN(pipe_splits_stages);
    RUN(pipe_cuts_words_without_blanks);
    RUN(pipe_inside_quotes_is_a_plain_character);
    RUN(pipe_with_redirections_at_the_ends);
    RUN(sixteen_stages);
    RUN(seventeen_arguments_over_all_stages);
    RUN(pipe_counts_as_a_redirection);
    RUN(stage_without_a_command);
    RUN(pipe_errors_at_the_same_position);
    RUN(error_texts);
    return test_finish("test_parse");
}
