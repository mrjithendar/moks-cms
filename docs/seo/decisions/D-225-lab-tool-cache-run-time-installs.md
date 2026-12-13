## D-225 Lab runs install listed tools from an in-cluster tool cache (KAN-93, 2026-12-13)

- **Why.** Every tool the lab can run had to be built into its image (D-158), so each new topic waited for an image
  change and the image only grows. Step 2 of the self-installing lab plan (KAN-90) lets a run install what its command
  needs, without giving the sandbox internet access. This replaces D-158's "no tool is installed when a command runs".
- **Decision.**
  - **The list stays the allowlist.** A tool in `lab_tools.toml` with `install = "cache"` is not built into the image.
    Its URL and sha256 per architecture are still required, as for every tool.
  - **The tool cache** (`app/tool_cache.py`, standard library only, run from the lab image as
    `python3 -m app.tool_cache`) answers `GET /tools/<name>/<version>/<arch>`. It downloads only the URL the list
    gives for exactly that name and version, refuses a file whose sha256 differs, and keeps good files in
    `LAB_TOOL_CACHE_DIR`. Anything else is a 404 and nothing is fetched, so no separate list of download sites is needed
    for this step. `GET /healthz` for probes.
  - **The lab run** (`lab_runner.run_sandbox`): scans the command for the commands it runs (`commands_in`), fetches the
    cache tools among them into `/tmp/tools` (first on PATH), checks the sha256 again, runs the command, and if bash
    still says a listed cache tool is missing (exit 127: the scan missed it) installs it and runs once more. The PATH is
    restored after the login shell starts, so `/etc/profile` cannot drop `/tmp/tools` or the Python base set (D-224).
  - **Fallbacks.** `fallbacks = [...]` on a tool names drop-in replacements (`compat = "drop-in"`, the only kind for
    now). If a tool cannot be installed after `SEO_LAB_INSTALL_ATTEMPTS` tries, `SEO_LAB_INSTALL_WAIT_SECONDS` apart,
    the first fallback that installs runs under the tool's name. The result says so: "Verified with a fallback, not the
    tool the article names: terraform → tofu …" is a warning flag. A tool that could not be installed keeps D-158's
    warning, now with the reason.
  - **Settings.** `SEO_LAB_TOOL_CACHE_URL` (empty = off: cache tools are not offered to the writer and nothing is
    installed, as before), `SEO_LAB_INSTALL_ATTEMPTS` (1 = one try), `SEO_LAB_INSTALL_WAIT_SECONDS` (0 = no wait). The
    agent passes them to sandbox Jobs only; k3s-ro Jobs install nothing.
  - The writer and the run log list cache tools under "installed when a command needs them" only when the cache is on.
    The run's step record names the installed tools and fallbacks.
  - First cache tools: kustomize v5.8.3 and sops 3.13.3 (sha256 from each project's published checksums).
- **Not done.** The cache's Deployment, Service, storage and network rules (jithendar.com repo) come next; until
  `SEO_LAB_TOOL_CACHE_URL` is set, nothing changes in production. Skipping a failing option across runs until its health
  check passes, scale to zero (KAN-105), mirrors and Homebrew (KAN-94) and more tools are later steps.
