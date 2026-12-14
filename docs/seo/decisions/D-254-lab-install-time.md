## D-254 Lab installs get their own time, apart from the command's (2026-12-14, KAN-94)

- **Why.** `run_sandbox` gave the command `max(5, timeout_s - time since the installs started)`, and `LabManager`
  waited only `timeout_s` once the pod had started. So install time (tool cache, Python sets, npm tools) came out of
  the command's 45 s. Live: `python3 -c "import boto3"` (the `cloud` set) gave exit 124 "ephemeral lab job timed out
  after 45s" every time; `aws --version && wrangler --version && terraform version && helm version` spent about
  40 s installing, and then the command was killed after 5 s.
- **Change.** No new setting. Installs get the pod start time (`SEO_LAB_START_TIMEOUT_SECONDS`, 180 live) as
  their own limit:
  - `build_lab_job` sets `LAB_INSTALL_TIMEOUT_SECONDS` on sandbox Jobs that have the tool cache.
  - The runner keeps one `InstallClock` for both install passes, so the exit-127 second pass counts against it.
    Cache downloads, `pip`, `npm ci` and provider fetches get at most what is left of it.
  - An install that runs past the limit, or one that never got to start, is reported as "installing X took longer
    than N s (the lab's install time, …)" in `install_errors`. When the command then fails, the same line is added
    to its stderr as `[lab] …`.
  - The command gets its whole `timeout_s`, and its two runs share it.
  - The manager waits runner time + install time (+ start time with emulators) after the pod starts. The timeout
    message names both parts.
  - The Job's `activeDeadlineSeconds` and `longest_run_s` include the install time.
  - The flow's HTTP timeout for `/internal/lab/run` (lab_verify) adds one start time for the installs.
  - Without a tool cache, or with an old manager that sets no `LAB_INSTALL_TIMEOUT_SECONDS`, the installs get the
    command's time, and the command still gets its own.
- **Not changed.** The Terraform and brew mirrors stay off by the owner's choice.
- **Tests.** `test_lab_install_time.py`.
