## Lab: callbacks go to the pod that started the run (D-252, 2026-12-14)

- `seo-agent/app/execution/lab.py`: `starter_callback_base()`; `LabManager` uses `POD_IP` (or its `pod_ip`
  argument) for `LAB_CALLBACK_URL` and `LAB_RESEARCH_MCP_URL`, keeps the Service URL in `service_base_url`, and
  falls back to it without `POD_IP`.
- `seo-agent/app/main.py`: `lab_ready` logs `callback_base`.
- jithendar.com `kubernetes/seo-agent-40-seo-agent.yaml`: env `POD_IP` from `status.podIP` (merged first; harmless
  on its own).
- Tests: `test_lab_pod_callback.py`. `uv run pytest tests/test_lab*.py -q` and `ruff check` pass.
- Manual steps: none.
