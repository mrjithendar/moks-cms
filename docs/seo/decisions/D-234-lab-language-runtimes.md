## D-234 The lab installs language runtimes from the tool cache: Python versions, Java, Deno, Bun, Zig, Dart, PowerShell (KAN-101, 2026-12-14)

- **Why.** KAN-101: articles show code in many languages; the lab had only what KAN-92 built into the image
  (Python 3, Node.js, Go, gcc/g++/clang, bash, zsh).
- **Format.** A runtime that is a whole folder gets `bin = [paths inside the archive]` in `lab_tools.toml` instead
  of `member`: the run unpacks the checked archive into its tools folder (`.runtimes/<name>-<version>`, tar's "data"
  filter, zip names checked, zip file modes kept) and links each path onto PATH under its own file name. Any of those
  commands installs the runtime (`javac` installs `java`, `pip3.13` installs `python3.13`). Folder runtimes are cache
  tools only, never built into the image. `.tar.xz` downloads are read too.
- **Memory.** A lab run now writes a cache download to a file as it arrives (1 MB at a time) instead of holding it
  in memory, and the cache sends files from disk in pieces: a JDK is 200 MB and the lab pod's memory limit is 512 MiB.
- **Shipped.** Python 3.12, 3.13, 3.14 (python-build-standalone, with pip), Java 21 (Temurin JDK: java, javac, jar,
  jshell), Deno, Bun, uv, Zig, Dart, PowerShell. Every sha256 is the project's published checksum; CI's
  `check --cache-tools` downloads, unpacks and runs each on amd64 and arm64.
- **Scratch space.** Unpacked runtimes live in the run's `/tmp`; the sandbox Job's `/tmp` emptyDir limit in
  jithendar.com must hold them (a JDK unpacks to about 330 MB, Dart about 500 MB).
- **Left out, and why.**
  - No published sha256: wasmtime, duckdb CLI. Only sha512: .NET SDK, Maven.
  - Needs an installer, not an unpack: Rust (rustup / `install.sh` components), Haskell (ghcup bindist `make
    install`), Swift (signature only, no sha256).
  - Arch-independent downloads (no `{arch}` in the URL): Kotlin compiler, Gradle, scala-cli's JVM launcher. Needs a
    list change to allow them.
  - URL uses two different names for one architecture: Julia (`x64` folder, `x86_64` file).
  - From Ubuntu packages, so they need the apt mirror (KAN-94): Ruby, PHP, Lua, Perl modules, R, Erlang/Elixir, fish.
  - Package registries (PyPI beyond the base set, npm, crates.io, Maven Central, NuGet, RubyGems, Packagist, Hex,
    Hackage, CRAN, LuaRocks, pub.dev): mirrors, KAN-94.
  - mise and per-draft version requests (`node 22`): mise downloads from the internet itself; versions are list
    entries for now (three Pythons).
  - Language detection from code fences, compile-and-run helpers, hello-world per language in CI: not built; CI runs
    each runtime's version check.
