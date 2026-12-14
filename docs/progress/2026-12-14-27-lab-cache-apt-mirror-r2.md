## Lab tool cache: apt mirror and R2 copies of mirror files (D-256, KAN-94, 2026-12-14)

- `seo-agent/app/tool_mirrors_apt.py` (new): the apt mirror; Release checked with `sqv`/`gpgv`, index files and
  `.deb`s checked by sha256 against the signed chain.
- `seo-agent/app/tool_mirrors.py`: `apt` in `MIRRORS`; `_file` reads volume → R2 → site and writes the R2 copy (and a
  path pointer when the request carries no sha256); PyPI files checked against the kept index page's hash.
- `seo-agent/app/tool_cache_r2.py`: `get_pointer`/`put_pointer`. `seo-agent/app/tool_cache.py`: the mirrors get the R2 copy.
- `seo-agent/app/lab_packages.py`: `apt_env` (APT_CONFIG, BASH_ENV with the `apt-get install` → download + `dpkg-deb -x`
  function) in `mirror_env`. `lab_runner.py` unchanged.
- `seo-agent/Dockerfile.lab`: copies `tool_mirrors_apt.py`.
- Tests: `test_lab_mirrors_apt.py`. `uv run pytest tests/test_lab_mirrors*.py tests/test_lab_tool_cache*.py tests/test_lab_tools.py -q`, ruff and mypy pass.
- Manual steps: add `apt` to `LAB_TOOL_CACHE_MIRRORS` in jithendar.com when wanted (owner); R2 copies start when the
  R2 token is added.
