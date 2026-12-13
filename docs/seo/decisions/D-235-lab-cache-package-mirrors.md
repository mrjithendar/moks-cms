## D-235 Package mirrors in the lab tool cache: Python sets, npm, Terraform providers, Homebrew bottles (KAN-94, 2026-12-14)

- **Why.** Step 3 of the lab plan: a lab command that imports a Python package, runs `npm install` or
  `terraform init` needs a package registry, and the lab pod has no internet route. Only the tool cache may fetch.
- **Cache side** (`seo-agent/app/tool_mirrors.py`, routed from `app/tool_cache.py`). Each mirror is off until named in
  `LAB_TOOL_CACHE_MIRRORS` on the lab-tool-cache Deployment (comma list of `pypi`, `npm`, `terraform`, `brew`; empty,
  the default, = all off). Which sites the cache may reach is the owner's open "approved sites" decision.
  - PyPI: `/pypi/simple/<name>/` and `/pypi/files/...`, only for packages named in a Python set's lock file.
  - npm: `/npm/<name>` and its tarballs; npm checks each tarball against the lock's integrity.
  - Terraform/OpenTofu providers: `/terraform/<host>/<ns>/<type>/versions` and `.../<version>/linux_<arch>.zip`, from
    registry.terraform.io and registry.opentofu.org only. A zip is refused unless its sha256 is the registry's.
  - Homebrew (homebrew/core only): `/brew/api/formula/<name>.json` and `/brew/bottles/<name>/<sha256>`, which serves a
    bottle only when the formula lists that sha256, and checks it. No source builds, no taps, no casks.
  - Backup copies: files are kept under the cache volume. Index pages and package documents are kept too, and the last
    good copy is served (`X-Cache: stale`) when the site is down.
- **Lab side** (`seo-agent/app/lab_packages.py`, used by `run_sandbox`). With the tool cache on, every run gets
  `PIP_INDEX_URL`, `NPM_CONFIG_REGISTRY` and a `TF_CLI_CONFIG_FILE` with a filesystem mirror in its scratch folder.
  - Python sets (`lab/python-sets.toml`, locks `lab/sets/<set>.txt` from `lab/sets/compile.sh`): cloud, devops, data,
    ai, web, security. A command importing a set's module gets the set installed first with `pip --require-hashes
    --only-binary=:all: --target /tmp/venvs/<set>`, then PYTHONPATH and PATH point at it. "No module named X" for a
    set's module installs the set and runs the command once more.
  - Providers: when `terraform init`/`tofu init` fails naming a provider, the newest release for this architecture is
    fetched into the filesystem mirror and the command runs once more. Version constraints are not read yet.
  - Installs show in the run's report (`installed`, `install_errors`).
- **Not built, and why.**
  - apt: lab commands run as a non-root user on a read-only root filesystem, so `apt install` cannot work there.
  - Homebrew in the lab image: Homebrew plus its Ruby would add a few hundred MB to a 1.8 GB image (cap 2500 MB), and
    its scope, refresh schedule and source builds are open owner decisions. The cache side is ready for it.
  - Waiting on owner decisions: the ml set (torch, scikit-learn, scipy, onnxruntime), sentence-transformers (needs
    torch), Playwright and its browsers, scapy and impacket.
