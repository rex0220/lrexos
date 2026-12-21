# LrexOS 操作マニュアル（v0.5.0）

版 0.5（Phase 5a Step 3）　2026-12-21

## 0. この文書について

- LrexOS を使う人のための説明です。シェルの使い方、コマンド、リダイレクトとパイプ、デバイス、エラーの文、制約を書きます。
- 動きの正本は設計書（`requirements.md`・`architecture.md`・`syscall.md` など）です。食い違ったら、この文書を直します（`architecture.md` AD-34）。
- `console` の枠の例は、テスト（`tests/z80/manual.test.ts`）が、初期 FS で起動した OS に同じ行を打って、出力が同じことを確かめています。どの枠も、起動した直後（カレントディレクトリは `/`）から始まります。
- **自分のファイルがある FS で例を打つときは、気をつけてください。** 例の中でファイルを作る・書く・消す行（`/home` の `fruits.txt`・`copy.txt`・`hello.txt`・`n.txt`・`a.txt`・`b.txt` など）は、同じ名前のファイルがあれば、それを書き換えたり、消したりします。初期 FS と違う状態では、出力も変わることがあります。自分のファイルと重ならない名前で試してください。ファイルを変えるエラーの例は、どの状態でもエラーになる名前（`/dev/nosuch`・`/`）にしています。6 章の `nosuch` と `/home/readme.txt` は、その名前のプログラムがあれば、それを動かします。
- v0.5.0 では、Z80-Lens の画面に LrexOS モードと、ファイルの Import・Export の画面が入ります（要件 REL-07）。画面での使い方は、Z80-Lens の画面ができてから、この文書に書き足します（Phase 5a）。それまでの章は、LrexOS の中の使い方です。

## 1. 起動とプロンプト

起動すると、版と機械の情報を出して、プロンプトを出します。

```console
LrexOS v0.5.0
Copyright (c) 2026 rex0220
Licensed under the MIT License.

Platform : Z80-Lens
CPU      : Z80
Memory   : 64 KiB
Storage  : HostFS (protocol 1)

lrex:/$ ls
bin  dev  etc  home  tmp
lrex:/$ cd /home
lrex:/home$ cat readme.txt
Welcome to LrexOS.
Type "help" to see the commands.
lrex:/home$ pwd
/home
```

- プロンプトは `lrex:<カレントディレクトリ>$ ` です。
- `Storage` の行は、HostFS（Z80-Lens の仮想ファイルデバイス）の状態です。HostFS が無いと `none (HostFS not found)`、版が合わないと `none (HostFS protocol <版> not supported)` になります。そのときも、組み込みコマンドと `/dev` は使えます。ファイルの操作と外部コマンド（`/bin` は HostFS の中）は `I/O error` になります。
- `reboot` で OS を起動し直します。開いているファイルを閉じ、カレントディレクトリを `/` に戻します。ファイルの中身は残ります。
- Z80-Lens の Reset は、OS を置き直して起動します。ファイルの中身は残り、実行の履歴は消えます。止まらなくなったときは Reset を使います（7 章）。

### 初期 FS

| パス | 中身 |
|---|---|
| `/bin` | 外部コマンド 11 本（3 章） |
| `/dev` | デバイス（5 章） |
| `/etc` | 空 |
| `/home` | `readme.txt` |
| `/tmp` | 空。パイプが一時ファイルを置きます（4.2） |

## 2. 行の入力

| キー | 動き |
|---|---|
| Enter | 行を決めて実行します（CR・LF・CR LF のどれでもよい） |
| BS・DEL | 1 文字を消します |
| TAB | 文字として入ります（語の区切りにもなります） |
| Ctrl-C | 入力中の行を捨てて `^C` を出し、新しいプロンプトを出します。コマンドの実行中なら、コマンドを終えます（7 章） |
| Ctrl-D | 行の先頭で、コマンドの入力の終わり（EOF）になります。シェルのプロンプトでは何もしません |

- 1 行は 127 文字までです。それより先の文字は入りません（エコーもしません）。
- 文字は ASCII です。`0x80` 以上のバイトは、そのまま出しますが、表示は保証しません。
- ほかの制御文字は無視します。
- **Ctrl-C は、先に打った文字も捨てます。** 受け取って、まだ読んでいない文字は、すべて消えます（Unix の Ctrl-C と同じ）。
- コマンドが読んだ行の残りは、コマンドが終わるときに捨てます。シェルが、それをコマンドとして読むことはありません。

### 語の区切り

- 語は、空白と TAB で区切ります。引数は、コマンドの名前を含めて 16 個までです。
- `"…"` と `'…'` で、空白を含む語を作れます。引用符の中では、空白・`<`・`>`・`|`・もう一方の引用符は、ただの文字です。エスケープ（`\`）はありません。
- `""` は空の引数になります。

```console
lrex:/$ echo "a  b" 'c "d"' e""f
a  b c "d" ef
```

## 3. コマンド

`help` で一覧を出します。

```console
lrex:/$ help
Built-in commands:
  help            show this help
  cd [dir]        change the current directory
  pwd             print the current directory
  echo [arg...]   print the arguments
  reboot          restart the OS
External commands (in /bin):
  ls [-1] [path]   cat [file...]   cp src dst   rm file...
  mkdir dir...   uname   hello [arg...]
  grep text [file...]   wc [file...]   head [-n lines] [file]
  hexdump [file...]
Redirection and pipes:
  command < file   command > file   command >> file
  command | command
```

### 3.1 組み込みコマンド（5 本）

| コマンド | 動き |
|---|---|
| `help` | 一覧を出します |
| `cd [ディレクトリ]` | カレントディレクトリを変えます。引数が無ければ `/` へ移ります |
| `pwd` | カレントディレクトリを出します |
| `echo [引数…]` | 引数を空白 1 つでつなぎ、改行を付けて出します。オプションはありません |
| `reboot` | OS を起動し直します |

- 使わない引数（`help`・`pwd`・`reboot` の引数と、`cd` の 2 つ目からの引数）は無視します。

### 3.2 外部コマンド（11 本）

外部コマンドは `/bin` にあるプログラムです。名前に `/` を含めると、そのパスのプログラムを動かします（`/bin/ls`、`./prog` など）。

| コマンド | 動き | エラーの後 |
|---|---|---|
| `ls [-1] [パス]` | ディレクトリの中の名前を、バイトの順に、空白 2 つで区切って 1 行に出します。`-1` なら 1 行に 1 つ。パスが無ければカレントディレクトリ。ファイルやデバイスなら、打ったパスをそのまま出します | 止まる |
| `cat [ファイル…]` | ファイルの中身を順に出します。ファイルが無ければ標準入力を読みます | 止まる |
| `cp 元 先` | 通常のファイルを写します。先は、作るか空にして書きます | 止まる |
| `rm ファイル…` | ファイルを消します。ディレクトリは消せません | 続ける |
| `mkdir ディレクトリ…` | ディレクトリを作ります。親は先にあること | 続ける |
| `uname` | `LrexOS <版> z80` を出します | — |
| `hello [引数…]` | あいさつの文と、引数を 1 行ずつ出します（アプリのひな形） | — |
| `grep 文字列 [ファイル…]` | 文字列を含む行を出します。ファイルが 2 つ以上なら、行の前に `ファイル名:` を付けます | 続ける |
| `wc [ファイル…]` | 行・語・バイトの数を出します。ファイルが 2 つ以上なら、`total` の行も出します | 続ける |
| `head [-n 行数] [ファイル]` | 先頭の行（既定は 10 行）を出します。行数は 0〜32767。ファイルは 1 つまで | 止まる |
| `hexdump [ファイル…]` | 16 バイトずつ、位置・16 進・文字の形で出します。ファイルが 2 つ以上なら、つないで出します | 止まる |

- 「エラーの後」は、ファイルを開けないなどの入力のエラーの後に、残りの引数を続けるかです。続けるコマンドも、1 つでもエラーがあれば失敗で終わります。
- `cp` は、先が既存のディレクトリのとき、元と先が同じファイルのとき、元がファイルでないときにエラーになります（同じファイルは `cp: Resource busy`）。
- オプションは `ls -1` と `head -n` の 2 つだけで、書式の位置（最初の引数）に書きます。ほかの `-` で始まる引数は、名前や文字列として読みます（`grep -v x` は、ファイル `x` から `-v` を探します）。
- `grep` は、固定の文字列を探します（正規表現はありません）。大文字と小文字を区別します。
- `grep`・`wc`・`head` は、行を LF で区切ります。最後の行が LF で終わらないときは、コマンドごとに次のとおりです。
  - `grep`: その行も調べます。一致すれば、LF を付けて出します。
  - `head`: その行も出します。LF は付けません。
  - `wc`: 行の数は LF の数なので、その行は行の数に入りません。語とバイトの数には入ります。
- `wc` の語は、空白・TAB・LF・VT・FF・CR で区切ったものです。数は 7 桁の幅で右にそろえます。
- 引数の数が書式に合わないとき（`cp` が 2 つでない、`rm`・`mkdir` が無い、`grep` の文字列が無い、`ls` のパスが 2 つ以上、`head` のファイルが 2 つ以上か、行数が正しくない）は、`<名前>: Invalid argument` を出して、何もせずに終わります。ただし、`>` のリダイレクトは、シェルがコマンドを動かす前に開くので、そのファイルは空になります（4.1）。

```console
lrex:/$ cd /home
lrex:/home$ echo apple > fruits.txt
lrex:/home$ echo banana >> fruits.txt
lrex:/home$ echo cherry >> fruits.txt
lrex:/home$ cat fruits.txt
apple
banana
cherry
lrex:/home$ grep an fruits.txt readme.txt
fruits.txt:banana
readme.txt:Type "help" to see the commands.
lrex:/home$ wc fruits.txt readme.txt
      3       3      20 fruits.txt
      2       9      52 readme.txt
      5      12      72 total
lrex:/home$ head -n 2 fruits.txt
apple
banana
lrex:/home$ cp fruits.txt copy.txt
lrex:/home$ mkdir notes
lrex:/home$ ls
copy.txt  fruits.txt  notes  readme.txt
lrex:/home$ rm copy.txt
lrex:/home$ ls -1
fruits.txt
notes
readme.txt
lrex:/home$ echo Hello, LrexOS! > hello.txt
lrex:/home$ hexdump hello.txt
00000000  48 65 6C 6C 6F 2C 20 4C  72 65 78 4F 53 21 0A     |Hello, LrexOS!.|
lrex:/home$ uname
LrexOS 0.5.0 z80
lrex:/home$ hello a "b c"
Hello from a C application!
a
b c
```

### 3.3 終了コード

シェルは終了コードを表示しません。v1.0 には、終了コードで次の動きを変える書き方（`&&` など）もありません。アプリを作るときのために書きます。

| コマンド | 終了コード |
|---|---|
| `grep` | 一致した行があれば 0、無ければ 1、エラーがあれば 2 |
| ほかの 10 本 | 成功なら 0、失敗なら 1 |

## 4. リダイレクトとパイプ

### 4.1 リダイレクト

| 書き方 | 動き |
|---|---|
| `コマンド < ファイル` | ファイルを標準入力にします。ファイルは先にあること |
| `コマンド > ファイル` | 標準出力をファイルに書きます。ファイルを作るか、空にします |
| `コマンド >> ファイル` | 標準出力をファイルの終わりに足します。無ければ作ります |

- 記号の前後の空白は無くてもかまいません（`echo a>b`）。行のどこに書いてもかまいません（`> f echo a`）。
- 入力と出力は、1 行に 1 つずつまでです。両方を同時に使えます。
- 組み込みコマンドにも効きます。
- ファイルを開けなければ、`<コマンドの名前>: <エラーの文>` を出し、コマンドを実行しません。入力を先に開きます。入力を開けなければ、出力のファイルは開きません（作りも空にもしません）。
- **`>` のファイルは、コマンドを動かす前に、作るか空にします。** コマンドが見つからないとき、引数が正しくないとき、コマンドが失敗したときも、元の中身は無くなります（下の例の `cp n.txt > n.txt`）。
- 標準エラー出力のリダイレクト（`2>`）はありません。`2>f` は、引数 `2` と `> f` になります。

```console
lrex:/$ cd /home
lrex:/home$ echo one > n.txt
lrex:/home$ echo two >> n.txt
lrex:/home$ wc < n.txt
      2       2       8
lrex:/home$ cat < /dev/nosuch > out.txt
cat: No such file or directory
lrex:/home$ ls
n.txt  readme.txt
lrex:/home$ cp n.txt > n.txt
cp: Invalid argument
lrex:/home$ wc n.txt
      0       0       0 n.txt
```

### 4.2 パイプ

`コマンド | コマンド` で、前のコマンドの標準出力を、次のコマンドの標準入力に渡します。

- 段はいくつでもかまいません（引数は、すべての段の合計で 16 個まで）。
- `<` は最初の段に、`>`・`>>` は最後の段にだけ書けます。
- 段には、外部コマンドと `help`・`pwd`・`echo` を置けます。`cd`・`reboot` は置けません。
- 前の段が失敗しても、次の段を実行します。
- Ctrl-C で段が終わったら、後の段は実行しません。

```console
lrex:/$ ls -1 /bin | grep c
cat
cp
wc
lrex:/$ ls /bin | wc
      1      11      62
lrex:/$ echo a | cat | cat | cat
a
lrex:/$ help | head -n 1
Built-in commands:
```

**v1.0 の動き**（将来、段を並行に動かす形に替えると、変わります）:

- 段は 1 つずつ順に動きます。前の段は、出力を `/tmp` の一時ファイルに最後まで書きます。次の段は、それを読みます。出力は、最後の段が動くときにまとめて出ます。
- 段の間で渡せるのは、1 ファイルの上限（1 MiB）と、FS の空きまでです。前の段の書き込みが上限か空きをまたぐと、入る分だけを書き、さらに書こうとすると `No space left on device` になります（コマンドは、そこで失敗して終わります）。書けた分は、次の段に渡ります。
- 終わらないコマンドを前の段に置くと、上限まで書き続けます。Ctrl-C で止めます。
- 一時ファイルの v1.0 の名前は `/tmp/.pipe0`〜`/tmp/.pipe9` です。シェルは、まだ無い名前だけを使います。同じ名前のファイルがあれば、別の名前を使い、そのファイルは変えません（10 個ともあれば `lrex: pipe: File exists`）。
- 一時ファイルは、作ってから、シェルが消すのを試すまで、段のコマンドから守ります。書くために開くことと、消すことは `Resource busy` になります。消せなかったときも、そこで守るのをやめます。守るのは、シェルがその行で作った一時ファイルだけです。同じ形の名前でも、利用者が作ったファイルは守りません（段のコマンドで消せば、消えます）。読むために開くことは、ほかのファイルと同じです（書いている最中のファイルは、読むためにも開けません。7 章）。
- 一時ファイルは、行が終わるまでに消します。消せなかったときは `lrex: pipe: <エラーの文>` を出します。Reset で行が途中で止まったときも残ることがあります。残ったものは、`reboot` の後に `rm` で消してください。
- 一時ファイルを作れないとき（`/tmp` が無い、容量が足りないなど）と、前の段の一時ファイルを読むために開けないときは、`lrex: pipe: <エラーの文>` を出し、その段から後を実行しません。
- **パイプの実行中に、Z80-Lens から `/tmp` にファイルをアップロードしないでください。** 一時ファイルと同じ名前だと、上書きされることも、消されることもあります。アップロードは、プロンプトに戻ってから行います。
- パイプは HostFS に書くので、Z80-Lens の「Export していない変更」の表示が立ちます（表示は v0.5.0 の画面から）。
- 次のことは約束しません。頼らないでください: 段がいつ始まり、出力がいつ出るか。段どうしの副作用（ファイルを作る、消すなど）の順。後ろの段が入力を最後まで読まずに終わったときの、前の段の動き。一時ファイルの名前・置き場所・見え方（`ls /tmp` に見えるか）。

**同じファイルを読んで書くとき**: 出力のファイルは、最初の段を実行する前に開きます。そのため、`cat a | cat > a` では、`a` が空になってから、最初の段の `cat a` が `Resource busy` で失敗します。`a` の中身は無くなります。`cat < a | cat > a` は、入力の `a` を開いた後に、出力の `a` を開けずに止まり、どの段も実行しません。`a` は変わりません。

```console
lrex:/$ cd /home
lrex:/home$ echo keep > a.txt
lrex:/home$ cat a.txt | cat > a.txt
cat: Resource busy
lrex:/home$ wc a.txt
      0       0       0 a.txt
lrex:/home$ echo keep > b.txt
lrex:/home$ cat < b.txt | cat > b.txt
cat: Resource busy
lrex:/home$ cat b.txt
keep
```

## 5. デバイス

`/dev` の中は、OS が答えます（HostFS が無くても使えます）。作ることも、消すこともできません。

| デバイス | 読む | 書く |
|---|---|---|
| `/dev/tty` | 端末から 1 行ずつ読みます。行の先頭の Ctrl-D で終わり | 端末に出します |
| `/dev/led` | できない | 1 行に 1 つの 0〜255 の 10 進の数を、LED に出します |
| `/dev/dip` | DIP スイッチの値を、10 進の数と改行で読みます（例: `165`） | できない |
| `/dev/null` | すぐに終わり（空） | 捨てます |

- `/dev/led` に書く行は、数字だけです（先頭の 0 はかまいません）。空白・符号・256 以上の数の行は `Invalid argument` になり、LED は変わりません。空の行は何もしません。最後の行が改行で終わらなくても、閉じるときに出します。
- `/dev/dip` は、開いてから最初に読むときの値です。読み直すには、開き直します（もう一度コマンドを実行します）。
- 向きの違う使い方（`cat /dev/led`、`echo 1 > /dev/dip`）は `Invalid argument` です。

次の例は、DIP スイッチを 165（`10100101`）にしてから打ったものです。

<!-- manual-test: dip=165 led=5 -->
```console
lrex:/$ ls /dev
dip  led  null  tty
lrex:/$ cat /dev/dip
165
lrex:/$ echo 300 > /dev/led
echo: Invalid argument
lrex:/$ echo 5 > /dev/led
lrex:/$ cat /dev/led
cat: Invalid argument
lrex:/$ echo gone > /dev/null
lrex:/$ wc < /dev/null
      0       0       0
```

## 6. エラーの文

エラーは、標準エラー出力（端末）に、次の形で出ます（要件 SH-05）。リダイレクトとパイプでは、エラーの文はファイルに入らず、端末に出ます。

| 形 | 出すところ | 例 |
|---|---|---|
| `<名前>: <エラーの文>` | コマンドの実行と、コマンドが出すエラー。名前は、組み込みコマンド・探したコマンド・リダイレクトでは打った名前、外部コマンドが自分で出すときはコマンドの名前（`/bin/cat` と打っても `cat`） | `cat: No such file or directory` |
| `lrex: <文>` | シェルが行を読めないとき（下の 5 つ） | `lrex: unterminated quote` |
| `lrex: <名前>: not allowed in a pipeline` | パイプの段に `cd`・`reboot` を置いたとき | `lrex: cd: not allowed in a pipeline` |
| `lrex: pipe: <エラーの文>` | パイプの一時ファイルを作れない・読むために開けない・消せないとき | `lrex: pipe: No space left on device` |

- エラーの文は、ファイルの名前を含みません。`cat a b` で `cat: No such file or directory` が出たら、`a` か `b` のどちらかです。
- コマンドが見つからないときは `<名前>: No such file or directory` です。実行できないファイルは `<名前>: Exec format error`、ディレクトリは `<名前>: Is a directory` です。

```console
lrex:/$ nosuch
nosuch: No such file or directory
lrex:/$ /home/readme.txt
/home/readme.txt: Exec format error
lrex:/$ /bin/cat /home/nosuch
cat: No such file or directory
lrex:/$ cd /home/readme.txt
cd: Not a directory
lrex:/$ rm /
rm: Is a directory
lrex:/$ head -n x /home/readme.txt
head: Invalid argument
lrex:/$ echo "abc
lrex: unterminated quote
lrex:/$ ls | cd /home
lrex: cd: not allowed in a pipeline
```

### 6.1 シェルが行を読めないとき

どれも、コマンドを実行しません。左から読んで、最初に分かった 1 つを出します。

| 文 | 起きるとき |
|---|---|
| `too many arguments` | 引数が 16 個を超えた（パイプでは、すべての段の合計） |
| `too many redirections` | 同じ向きのリダイレクトが 2 つある。置けない段のリダイレクト（`a \| b < f`、`a > f \| b`） |
| `missing file name` | リダイレクトの記号の後に名前が無い |
| `unterminated quote` | 引用符が閉じていない |
| `missing command` | コマンドの無い段（`> f` だけの行、`\| b`、`a \|`、`a \|\| b`） |

### 6.2 エラーの文の一覧

| 文 | 主な意味 |
|---|---|
| `No such file or directory` | ファイル・ディレクトリ・コマンドが無い |
| `Interrupted` | Ctrl-C（シェルは表示しません。`^C` が出ます） |
| `I/O error` | HostFS が無い、HostFS の手順の誤り |
| `Exec format error` | 実行できる形（LRX）でない |
| `Bad file descriptor` | 開いていない FD を使った（アプリの誤り） |
| `Out of memory` | プログラムがメモリに入らない |
| `Bad address` | アプリが範囲の外の番地を渡した（アプリの誤り） |
| `Resource busy` | 開いているファイルを消そうとした。書いている最中のファイルを開こうとした。パイプの一時ファイルを変えようとした |
| `File exists` | 作ろうとした名前が、もうある |
| `Not a directory` | ディレクトリでないものを、ディレクトリとして使った |
| `Is a directory` | ディレクトリを、ファイルとして使った |
| `Invalid argument` | 引数の誤り。デバイスの向きの誤り。`/dev/led` の誤った行。`/dev` の中に作ろうとした |
| `Too many open files` | 開いている FD が多すぎる（アプリの誤り） |
| `No space left on device` | FS の空きが無い。1 ファイルの上限（1 MiB）に達した |
| `File name too long` | 名前が 63 バイトを、パスが 127 バイトを超えた |
| `Function not implemented` | 無い機能を呼んだ（アプリの誤り） |

## 7. 制約と注意

| 項目 | 内容 |
|---|---|
| メモリの保護 | ありません。アプリは OS の領域を壊せます。おかしくなったら Reset で戻ります（要件 MEM-06） |
| Ctrl-C で止まらないアプリ | システムコールを呼ばずに回り続けるアプリは、Ctrl-C で止まりません。Reset で戻ります（要件 CON-05） |
| 予期しない RST | `unexpected rst at 0x<番地>` を出して CPU が止まります。Reset で戻ります |
| 1 行の入力 | 127 文字まで |
| 引数 | コマンドの名前を含めて 16 個まで（パイプでは全体で） |
| 名前とパス | 名前は UTF-8 で 1〜63 バイト。`/`・制御文字は使えず、`.`・`..` という名前は作れません。パスは 127 バイトまで。ディレクトリの深さは 16 まで |
| ファイルの大きさ | 1 ファイル 1 MiB まで。FS 全体で 4 MiB まで。ファイルとディレクトリは合わせて 1,024 個まで |
| `grep` の長い行 | 1 行の先頭の 512 バイトだけを調べます。512 バイトより後ろだけにある文字列は見つけません。一致した行は、512 バイトを超える分も出します |
| `head` の行数 | 0〜32767 |
| 同時に開くファイル | FD（標準入出力を含めて 8 個）と HostFS のハンドル（16 個）の上限の中で、1 つのファイルを、読むために何回でも開けます。読んでいる間は、書くために開けません。書いている間は、ほかからは開けません（どちらも `Resource busy`） |
| パイプ | 4.2 の「v1.0 の動き」 |

## 変更履歴

| 版 | 日付 | 内容 |
|---|---|---|
| 0.1 | 2026-12-21 | 初版（Phase 4 Step 5。v0.4.0 の範囲） |
| 0.2 | 2026-12-21 | Codex のレビュー（`architecture.md` 付録 B.30）による。`>` のファイルはコマンドを動かす前に空になること（3.2・4.1。例を足した）、パイプの一時ファイルの名前の選び方・守り方・容量をまたぐ書き込み・約束しないこと（4.2。例を足した）、一時ファイルを読むために開けないとき（4.2・6 章）、最後の行が LF で終わらないときのコマンドごとの扱い（3.2）、同時に開くときの上限（7 章） |
| 0.3 | 2026-12-21 | Codex の再レビュー（`architecture.md` 付録 B.31）による。4.2 の `rm` の例を外した（`/tmp/.pipe0` という名前の利用者のファイルがあると、それを消すため）。守るのはシェルが作った一時ファイルだけで、同じ形の名前の利用者のファイルは守らないことを書いた |
| 0.4 | 2026-12-21 | Codex の再レビュー（2 回目。`architecture.md` 付録 B.32）による。初期 FS と違う状態で打つと、利用者のファイルを消したり上書きしたりするエラーの例を、どの状態でもエラーになる名前に替えた（4.1 の `cat < /dev/nosuch > out.txt`、6 章の `rm /`）。0 章に、自分のファイルがある FS で例を打つときの注意を書いた |
| 0.5 | 2026-12-21 | v0.5.0 の版にした（Phase 5a Step 3。`VERSION` を 0.5.0 にしたので、起動の表示と `uname` の例の版を直した）。0 章の画面の説明を、v0.5.0 の予定に直した（画面での使い方は、Z80-Lens の画面ができてから書き足す） |
