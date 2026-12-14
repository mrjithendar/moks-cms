## Lab installs: SEO_LAB_INSTALL_TIMEOUT_SECONDS, 300 s live, sandbox CPU limit 1 (D-273, 2026-12-14)

- New setting `SEO_LAB_INSTALL_TIMEOUT_SECONDS` (unset = the start time, D-254), passed to `LabManager`; the Job
  deadline, `longest_run_s`, the flow's lab timeout and the Lab settings row use it.
- jithendar.com sets 300 and raises the sandbox CPU limit to 1, so `sentence-transformers` (189 s on 0.5 CPU) fits.
- Tests: `seo-agent/tests/test_lab_install_timeout.py`; `test_lab_settings.py` updated.
