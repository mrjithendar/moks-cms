## D-224 The lab image has the Linux basics and a Python base set built in (KAN-92, 2026-12-13)

- **Why.** Most drafts that failed the lab check failed on a missing tool: the image had bash, curl, jq, openssl, ssh,
  python3 and the four tools on the list (D-158). An article using `git`, `dig`, `rg` or `import requests` could not
  be checked. Step 1 of the self-installing lab plan (KAN-90) builds the tools articles use most into the image, before
  the tool cache (KAN-93) installs the rest on demand.
- **Decision.**
  - **Ubuntu packages** in `Dockerfile.lab`: shell and text (zsh, less, file, tree), archives (zip, xz, zstd, bzip2),
    data (yq, xmlstarlet, sqlite3, ripgrep, fd), network (wget, dig, ip, ss, ping, traceroute, mtr, nc, socat, nmap,
    tcpdump), debugging (htop, lsof, strace, ltrace, gdb, iostat, ps), build (git, make, gcc, g++, clang, cmake, node,
    npm, go) and shellcheck, shfmt, iptables, nft. Each command is in `base_commands` in `lab_tools.toml`, so CI checks
    it is on PATH and the writer and run log name it.
  - **Python base set**: requests, httpx, pydantic, pyyaml, pytest, ruff, rich, locked with a hash for every file in
    `seo-agent/lab/python-base.txt` (`uv pip compile --universal --generate-hashes`), installed with
    `pip --require-hashes --only-binary=:all:` into `/opt/lab-python`, first on PATH. New `python_modules` in the list:
    CI checks each imports, and the writer is told `python3 can import …`.
  - **Image size** is printed in the job summary of every lab build. It fails the build only if the owner sets the
    repository variable `LAB_IMAGE_MAX_MB`; empty means no limit (KAN-91 decision).
  - `seo-agent/lab/` belongs to the lab image in `changed-images.mjs`.
- **Not done.** Nothing installs when a command runs; the sandbox still has no internet access. qemu for the other CPU
  type waits for step 8 (KAN-99).
