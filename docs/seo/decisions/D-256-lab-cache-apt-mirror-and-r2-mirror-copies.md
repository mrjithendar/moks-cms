## D-256 Lab tool cache: apt mirror and R2 copies of mirror files (KAN-94, 2026-12-14)

- **apt mirror (`apt` in `LAB_TOOL_CACHE_MIRRORS`, off by default).** `seo-agent/app/tool_mirrors_apt.py` mirrors
  the Ubuntu archive for the lab image's distro (Ubuntu 26.04, `Dockerfile.lab`): `archive.ubuntu.com/ubuntu`,
  `security.ubuntu.com/ubuntu` and `ports.ubuntu.com/ubuntu-ports` under `/apt/<host>/<root>/`.
  - `dists/<suite>/InRelease`, `Release`, `Release.gpg` are served as signed upstream (kept, stale copy when the
    site is down). apt checks them with the keyring already in the image (`Signed-By` stays as in the image).
  - The cache trusts a Release only after `sqv` or `gpgv` checks `Release.gpg` with
    `/usr/share/keyrings/ubuntu-archive-keyring.gpg` (`LAB_TOOL_CACHE_APT_KEYRING`). Index files under `dists/`
    (by path or `by-hash/SHA256/`) are served only when that Release names them, and refused unless the sha256
    matches. Each Packages index read is parsed for its `.deb` hashes.
  - A `.deb` under `pool/` is served only when a checked Packages index names it, and refused unless its sha256 is
    the index's: no hash, no file. Before `apt-get update` has gone through the cache, a `.deb` is a 404.
  - Upstream is plain HTTP, as in the image's own sources: the signature chain is what is trusted.
- **Non-root lab pods.** The lab pod runs as uid 10001 with a read-only root and no capabilities, so `apt-get
  install` (dpkg writing `/var/lib/dpkg` and `/usr`) cannot work. Instead `mirror_env` (`app/lab_packages.py`, not
  `lab_runner.py`) writes, under the scratch folder:
  - `apt/apt.conf` (`APT_CONFIG`): sources, lists, archives and caches in the scratch folder, `Debug::NoLocking`,
    no translations; dependencies are still resolved against the image's `/var/lib/dpkg/status`.
  - `apt/sources.list.d/lab-cache.sources`: the image's `ubuntu.sources` with every URI moved to the cache.
  - `apt/lab-apt.sh` (`BASH_ENV`, read by the runner's `bash -lc`): `apt-get`/`apt` functions whose `install` runs
    `apt-get install --download-only` and unpacks each `.deb` with `dpkg-deb -x` into `<scratch>/apt-root`, then puts
    its bin folders on `PATH` and lib folders on `LD_LIBRARY_PATH`. No maintainer scripts run, so packages that need
    them (services, alternatives) will not work. `sudo apt-get …` reaches the function too.
  - The pod cannot see `LAB_TOOL_CACHE_MIRRORS`, so the apt override is always set; with the mirror off apt gets the
    cache's "apt mirror is off" 404 instead of a DNS failure (the pod has no other route either way).
- **R2 copies of mirror files.** Wheels, npm tarballs, provider zips, bottles and apt index files and `.deb`s get
  the cache tools' second copy (D-236): read volume → R2 → site, at `lab-tool-cache/sha256/<sha256>`, written once.
  A file whose request carries no sha256 (npm tarballs; PyPI files whose kept index page gives none) also gets a
  pointer `lab-tool-cache/mirrors/<path>` holding its sha256, so an empty volume finds it. An R2 copy whose sha256 does
  not match is never served. PyPI files are now also checked against the `#sha256=` of the kept index page. Nothing
  changes until the R2 settings exist.
- **Owner step.** Turning `apt` on in jithendar.com (`LAB_TOOL_CACHE_MIRRORS`) is the owner's call; not done here.
- **Tests.** `tests/test_lab_mirrors_apt.py`.
