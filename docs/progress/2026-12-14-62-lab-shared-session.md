## Lab shared session, captured values and background blocks (D-290, KAN-126, 2026-12-14)

- `seo-agent/app/execution/lab_session.py` (new): `lab:` session tags, `Session` (env and folder carried over through
  an EXIT trap, `lab:export` captures, background blocks, readiness waits, clean-up), join/split of a session's blocks,
  `strip_session_tags`.
- `seo-agent/app/lab_runner.py`: a sandbox command with session tags runs as a `Session`; per-block results go back as
  `blocks`, redacted; the terminal capture of a session is its transcript.
- `seo-agent/app/execution/lab.py`: `session_results` checks and redacts the pod's per-block results again.
- `seo-agent/app/flows/lab_verify.py`: `_session_result` runs a session once; `split_session` gives each block its own
  result; skipped blocks are a warning; session tags removed from the draft; writer note.
- `seo-agent/app/metrics.py`: lab command outcome `skipped`.
- `seo-agent/Dockerfile.lab`: copies `lab_session.py`.
- Tests: `seo-agent/tests/test_lab_session.py` (real bash sessions, a background HTTP server with a readiness wait,
  time limits, logs and spans, the runner, the manager check, the flow with transcripts).
- Commands: `uv run pytest tests/test_lab_*.py tests/test_drafting_and_lab.py` pass, `ruff check app tests` and
  `mypy app` pass. Full suite left to CI.
- Manual steps: none; the lab image is rebuilt by the release.
