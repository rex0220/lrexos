# LrexOS

**A small, portable and observable operating system.**

LrexOS is a small Unix-like operating system written mainly in C, with assembly only for CPU-specific parts.
Its first platform is [Z80-Lens](https://github.com/rex0220/z80-lens), a Z80 simulator that runs in the browser.
The goal is not Linux or POSIX compatibility, but an OS small enough to read, run, change and observe as a whole.

> **Status: Phase 2 (v0.2.0) in progress** (implemented; the code review is next). Phase 1 is tagged `v0.1.0`.
> The OS boots on the Z80-Lens core (lrexos mode, with its HostFS) in headless tests, prints its banner and runs a resident shell with `help`, `cd`, `pwd`, `echo` and `reboot`.
> The kernel resolves paths, keeps a file descriptor table, answers `/dev`, and reads and writes HostFS files; the tests call these kernel functions directly.
> There are no redirection or external programs yet (Phases 3 and 4), and it does not run in the Z80-Lens browser UI yet (Phase 5a).
> The specifications are in [docs/](docs/) (Japanese), starting from [docs/requirements.md](docs/requirements.md) and [docs/architecture.md](docs/architecture.md).
> The baseline plan is [docs/LrexOS-development-plan-v0.4.md](docs/LrexOS-development-plan-v0.4.md) (Japanese).

日本語: [README.ja.md](README.ja.md)

## Build and test

You need [SDCC](https://sdcc.sourceforge.net/) 4.6.0 (exactly this version), Node.js 24, a C99 compiler (`cc`), GNU Make,
and a checkout of [Z80-Lens](https://github.com/rex0220/z80-lens) next to this repository (`../z80-lens`, at the commit in [z80-lens.ref](z80-lens.ref)).

```sh
make             # build the OS image: build/lrexos.ihx (and .noi, .map, size.txt)
make check       # check the layout and size, the portable part, and the warning settings
make test-host   # test the portable part with the host C compiler
npm install      # once: Vitest and TypeScript
npm test         # run the OS on the Z80-Lens core, and test the tools and the build
```

The OS is about 6.7 KiB of code and 0.6 KiB of data now; the measurements are in appendix C of [docs/architecture.md](docs/architecture.md).

## License

MIT License. See [LICENSE](LICENSE).
