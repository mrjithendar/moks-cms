## D-249 pip trusts the tool cache; mirror files stream to disk (2026-12-14)

- **Why.** The first live lab runs through the package mirrors (KAN-93, KAN-94) found two gaps.
  1. Every Python set failed: `aws --version` gave "use HTTPS instead … --trusted-host lab-tool-cache…" and "No
     matching distribution found for awscli==1.46.3". The cache is plain HTTP inside the cluster, and pip ignores an
     HTTP index unless its host is trusted.
  2. The mirrors held every package file whole in memory, twice (download, then the reply). wrangler's run fetched
     workerd's 52 MB tarball that way; several runs at once, or a larger wheel, can push the cache past its 1 GiB limit.
- **Change.**
  - `lab_packages.py`: `pip install` gets `--trusted-host <cache host>`, and `mirror_env` sets `PIP_TRUSTED_HOST` for
    a command's own `pip install`. Nothing gets weaker: pip still checks every file against the lock's sha256
    (`--require-hashes`), and the cache serves only packages named in a lock.
  - `tool_mirrors.py`: wheels, npm tarballs, provider zips and bottles stream to a temporary file while hashing, are
    renamed into place only when the sha256 is right, and are returned as a path. `tool_cache.py` sends a path from
    disk 1 MiB at a time, as it does for tools (D-240). Index pages and package documents stay in memory: they are small.
- **Checked live.** With the fix, the aws set installed from the mirror in 23 s (pip, awscli 1.46.3, `--require-hashes`).
  wrangler 4.173.1 installed with `npm ci` from the npm mirror and ran.
- **Not changed (owner numbers).** `SEO_LAB_JOB_TIMEOUT_SECONDS` (default 45, capped at 180) includes the install
  time, so a run that installs the aws set or wrangler (about 75 s) times out at the default.
- **Tests.** `test_lab_mirrors.py`: `--trusted-host` and `PIP_TRUSTED_HOST`; mirror files come back as paths; a bad
  provider zip leaves no file behind; a 3 MiB tarball goes through the cache's HTTP handler from disk.
