# LrexOS

**A small, portable and observable operating system.**

LrexOS is a small Unix-like operating system written mainly in C, with assembly only for CPU-specific parts.
Its first platform is [Z80-Lens](https://github.com/rex0220/z80-lens), a Z80 simulator that runs in the browser.
The goal is not Linux or POSIX compatibility, but an OS small enough to read, run, change and observe as a whole.

> **Status: v1.0.0**, the first full release, with every feature set in the requirements.
> The OS boots on the Z80-Lens core (lrexos mode, with its HostFS), prints its banner and runs a resident shell with `help`, `cd`, `pwd`, `echo` and `reboot`.
> The kernel resolves paths, keeps a file descriptor table, answers `/dev`, and reads and writes HostFS files.
> C programs built separately from the OS (LRX files, linked with a small libc) run through system calls: the initial file system holds the external commands `hello`, `ls`, `cat`, `cp`, `rm`, `mkdir`, `uname`, `grep`, `wc`, `head` and `hexdump` in `/bin`, and the shell looks commands up there.
> `/bin` also has four small sample programs to try and to read: `led` (count on the LEDs), `guess` (find your number in 8 questions), `memo` (keep notes in a file) and `primes`. Their sources are in [apps/](apps/).
> The shell handles redirection (`<`, `>`, `>>`) and pipes (through temporary files, running the stages one after another). Writing to `/dev/led` lights the LEDs, reading `/dev/dip` gives the DIP switch value, and error messages follow common forms.
> The operation manual is [docs/manual.md](docs/manual.md). To write an app, start from [docs/app-guide.md](docs/app-guide.md); to read or change the OS, from [docs/os-guide.md](docs/os-guide.md) (all in Japanese).
> **Try it in your browser:** <https://rex0220.github.io/z80-lens/?mode=lrexos> (LrexOS mode of Z80-Lens; v1.0.0 runs in Z80-Lens v2.2.0 or later, and v0.5.0 in the versions before it). Press **Run**, then type `help` in the terminal. You can run the shell, look inside the OS, and export and import its files.
> The specifications are in [docs/](docs/) (Japanese), starting from [docs/requirements.md](docs/requirements.md) and [docs/architecture.md](docs/architecture.md).
> The baseline plan is [docs/LrexOS-development-plan-v0.4.md](docs/LrexOS-development-plan-v0.4.md) (Japanese).

日本語: [README.ja.md](README.ja.md)

## Build and test

You need [SDCC](https://sdcc.sourceforge.net/) 4.6.0 (exactly this version, with `sdar`), Node.js 24, a C99 compiler (`cc`), GNU Make,
and a checkout of [Z80-Lens](https://github.com/rex0220/z80-lens) next to this repository (`../z80-lens`, at the commit in [z80-lens.ref](z80-lens.ref)).

```sh
make             # build the OS image (build/lrexos.ihx, .noi, .map, size.txt), the commands and samples (build/bin/*.lrx)
                 # and the initial file system (build/rootfs.json)
make check       # check the layout and size, the portable part and libc, the warning settings,
                 # and loops that SDCC 4.6.0 compiles wrongly
make test-host   # test the portable part and libc with the host C compiler
make test-host-san   # the same tests with ASan and UBSan, which catch memory errors and undefined behavior
npm install      # once: Vitest and TypeScript
make all test-apps link   # before npm test: the test programs and the link to Z80-Lens (external/z80-lens)
npm test         # run the OS and its programs on the Z80-Lens core, and test the tools and the build
```

The built OS image and initial file system are also on the [Releases](https://github.com/rex0220/lrexos/releases) page (from v1.0.0).

The OS is about 10.8 KiB of code and 0.9 KiB of data; the measurements are in appendix C of [docs/architecture.md](docs/architecture.md).

## License

MIT License. See [LICENSE](LICENSE).
