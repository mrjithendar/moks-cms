## D-240 The lab tool cache streams every download to disk, and every lab release checks the cache tools (KAN-93, 2026-12-14)

- **Why.** Checking the cache tools inside the live cache pod (`lab_tools.py check --cache-tools amd64`) was killed
  for memory (exit 137) and restarted the 1Gi cache container: the check downloaded 8 tools at once and each download
  was read whole into memory. The cache did the same for every upstream download and R2 copy. Language runtimes
  (D-234) are hundreds of MB. Separately, the cache-tools check only ran on PR builds, and PRs here are merged before
  their CI finishes, so it never ran for #418 or #422.
- **Decision: streaming.** Downloads go to a file 1 MiB at a time while being hashed (`lab_tools._download_to`,
  `download_file`); `install_tool`, the CI check and `ToolCache.get_path` use it, and an archive member is copied out
  in pieces. The R2 copy is sent from the file (its sha256, the key, is the signed payload hash) and fetched into a
  file (`R2Copy.put_file`, `get_to`). The handler already served files from disk in pieces. A caller that passes a
  `download` returning bytes (the tests) still works.
- **Decision: release check.** A new job, `check cache tools (<arch>)`, runs the same check on the lab image each
  release just pushed, for amd64 and arm64. It is its own job, after `release lab`, and `publish` does not wait for
  it: a broken tool shows as a red job without holding up the release (the image is already pushed, and a bad cache
  tool only fails the lab runs that need it). It runs on every lab release, not only when `lab_tools.toml` changed:
  one release often carries several merges (a newer release replaces a waiting one), so a diff against the previous
  commit would miss tools, and the upstream files can change or vanish without a commit here.
- **Not done.** The package mirrors (`app/tool_mirrors.py`, D-235) still hold one package in memory while serving it;
  large wheels (the `ml` set) would need the same change.
