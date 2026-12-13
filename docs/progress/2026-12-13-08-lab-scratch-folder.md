## Lab commands in a scratch folder; read-only writes are warnings (D-195, KAN-35, 2026-12-13)

- `seo-agent/app/lab_runner.py` `_run_command`: sandbox commands run with `cwd` = a fresh `TemporaryDirectory` under `/tmp`.
- `seo-agent/app/execution/lab.py` `read_only_failure`; `seo-agent/app/flows/lab_verify.py` flags it as a warning.
- `seo-agent/app/crews/editorial.py` `lab_tag_note`: one sentence on the empty folder and relative paths.
- Tests: `seo-agent/tests/test_drafting_and_lab.py` (a real bash run writes in an empty folder that is removed; a
  read-only failure is a warning while another failure stays an error).
- Manual steps: none for new drafts. A draft written before the release keeps its stored error flag (flags cannot be
  dismissed, and an edit of the post re-validates against the same draft): generate it again after the crews and lab
  images are released.
