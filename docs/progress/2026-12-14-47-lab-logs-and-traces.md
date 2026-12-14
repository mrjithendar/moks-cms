## Lab logs and traces: each step in words, one trace per run (D-274, 2026-12-14)

- The lab pod (`seo-agent/app/lab_runner.py`) logs one JSON line per step: run start with its purpose and what it
  was given, each install, command start and end, capture, result sent, fallbacks. Each line has `lab_run_id` and
  `trace_id`. No tokens and no command output.
- seo-agent (`app/execution/lab.py`) logs `lab_run_started`, `lab_pod_scheduled`, `lab_pod_started`,
  `lab_run_finished` / `lab_run_not_started`, slot waits, pool wakes and fallbacks with the same run id. httpx request
  lines are off at INFO (`app/logs.py`).
- Traces: `lab.run` span (child of the flow's span through `traceparent`), `lab.attempt` per pod, and the pod's
  install and command steps as child spans, sent back with the result. `TRACEPARENT` goes into the pod's env.
- `lab_packages.Packages` and `lab_runner.Installer` report each install through `on_install`.
- Tests: `seo-agent/tests/test_lab_logs.py` (new); `test_drafting_and_lab.py` patch updated for the new keyword.
  Ran `uv run pytest tests/test_lab*.py tests/test_drafting_and_lab.py tests/test_observability.py tests/test_langfuse.py -q`,
  `uv run ruff check .`, `uv run --frozen mypy app`.
