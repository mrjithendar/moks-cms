## D-269 Lab: Homebrew installs bottles from homebrew/core only, never builds from source (KAN-91, 2026-12-14)

- **Owner's decision (2026-12-14, KAN-91).** Any formula in homebrew/core may be installed, as a bottle only, never
  built from source. The package list is refreshed at least daily.
- **Before.** Nothing stopped a source build: `brew install -s`, `--HEAD`, or a formula without a bottle for the
  node's CPU would try to download source. The sandbox has no internet, so it failed, but with download errors, not a
  reason.
- **Enforced.** The `brew` wrapper (`lab/brew/brew`, D-263) moved to `/opt/lab-brew/bin`, first on PATH, so every
  `brew` in a run goes through it. It unsets `HOMEBREW_NO_INSTALL_FROM_API` and `HOMEBREW_BUILD_FROM_SOURCE`. For
  `install`, `reinstall` and `upgrade` it refuses `-s`/`--build-from-source`, `--HEAD`, `--build-bottle`,
  `--bottle-arch`, `--interactive`, `--debug-symbols`, `--cc`, `--git` and `--keep-tmp`. It also refuses `--cask`, any
  `tap/name` other than `homebrew/core/…`, and formula files. It refuses `tap`, `untap`, `tap-new`, `extract`,
  `create`, `edit`, `bottle` and `test-bot`. Before brew starts, it lists the named formulae and their runtime
  dependencies (`brew deps`), then refuses with "no x86_64_linux bottle for: …" (or `arm64_linux`) when one has no
  bottle for this CPU and no `all` bottle. Every refusal ends with "The lab installs bottles from homebrew/core only
  and never builds from source (D-269)".
- **Not covered.** Calling `/home/linuxbrew/.linuxbrew/bin/brew` by its full path skips the wrapper. A source build
  still cannot happen then: the tool cache serves only bottles and manifests that the signed package list names, and
  the sandbox has no other way out.
- **Daily refresh.** Already done, and more often: a run starts with an empty Homebrew cache and fetches
  `internal/packages.<tag>.jws.json` from the tool cache. The cache revalidates it against formulae.brew.sh on every
  request (conditional GET, D-255) and serves its kept copy only when the site is down. So every run sees the list as
  it is now. No timer is needed.
- **CI.** The lab image smoke test checks that `brew install --build-from-source jq` is refused with this message.
