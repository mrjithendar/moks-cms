## D-263 Lab: real Homebrew, bottles through the tool cache (KAN-94, 2026-12-14)

- **Why.** The owner chose real Homebrew over a stand-in script: `brew install <formula>` in a sandbox lab run must
  work offline. The cache's brew mirror (D-235) was written for an older API (`/api/formula/<name>.json` and a bottle
  path by name) that Homebrew 7 no longer uses, and it was never turned on.
- **Image.** `Dockerfile.lab` clones Homebrew `7.0.21` (tag) and refuses any commit but
  `013bf00d550d9645bbbb3bc62071157d5069ec9f`. Its portable Ruby is installed at build time (`brew vendor-install
  ruby`, sha256 from Homebrew's own file), so a run downloads only bottles. Homebrew sits read-only at `/opt/linuxbrew`,
  owned by uid 10001. Settings: `HOMEBREW_NO_AUTO_UPDATE`, `NO_ANALYTICS`, `NO_INSTALL_CLEANUP`, `NO_ENV_HINTS`,
  `NO_INSTALLED_DEPENDENTS_CHECK`, `NO_GITHUB_API`. PATH starts with the prefix's `bin` and `sbin`, as `brew shellenv`
  would. Added about 85 MB (repository 36 MB, portable Ruby about 47 MB); the amd64 image is 2,208 MB in CI (cap 2,500).
- **Writable prefix.** Bottles pour only into `/home/linuxbrew/.linuxbrew`. `build_lab_job` gives sandbox pods an
  emptyDir at `/home/linuxbrew`, as large as the template's `tmp` volume. brew also refuses to install unless its
  repository is writable (`Keg.must_be_writable_directories`), so copying nothing, the `brew` wrapper
  (`lab/brew/brew`, `/usr/local/bin/brew`) lays out the standard Linux tree on the first call: `Homebrew/` is a real
  folder of links into `/opt/linuxbrew`, and `bin/brew` links to `../Homebrew/bin/brew`. brew then reads its
  repository as `/home/linuxbrew/.linuxbrew/Homebrew`. Cellar, `opt`, `var` and the link folders are on the emptyDir.
  `HOMEBREW_CACHE`, `HOMEBREW_TEMP`, `HOMEBREW_LOGS` (and HOME) are in the run's scratch folder (`mirror_env`).
- **Offline.** Homebrew 7 reads one file, `internal/packages.<tag>.jws.json` (signed), then each bottle's manifest and
  blob by sha256 from ghcr.io. A run sets `HOMEBREW_API_DOMAIN=<cache>/brew/api` and
  `HOMEBREW_ARTIFACT_DOMAIN=<cache>/brew` with `HOMEBREW_ARTIFACT_DOMAIN_NO_FALLBACK=1`: the cache is an OCI proxy of
  ghcr.io for bottles and manifests, so the manifests' relocation data comes too, and brew never tries ghcr.io. It
  does not set `HOMEBREW_BOTTLE_DOMAIN`: Homebrew 7 treats that as a flat-file mirror, without manifests, and falls
  back to ghcr.io.
- **The mirror.** `GET /brew/api/internal/packages.<tag>.jws.json` is kept and revalidated like other index pages
  (D-255) and served unchanged: brew checks Homebrew's signature. `GET /brew/v2/homebrew/core/<image>/blobs|manifests/
  sha256:<sha>` is served only when a kept package list names that sha256, and refused unless the file has it. brew
  checks each sha256 against the signed list as well. Files get the R2 copy (D-256) by sha256. Manifests by tag are
  refused: tags move.
- **Writer note (D-248).** With the tool cache on, the note says `brew install <formula>` works in the sandbox.
- **Turned on** in jithendar.com (`LAB_TOOL_CACHE_MIRRORS` gains `brew`) after this image is released. The cache's
  egress already allows 443 to public addresses (formulae.brew.sh, ghcr.io, pkg-containers.githubusercontent.com).
