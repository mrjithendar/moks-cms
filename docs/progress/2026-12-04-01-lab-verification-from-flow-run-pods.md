## Lab verification from flow-run pods (2026-12-04, D-144)

- **What changed.** new_article_flow's lab verification never ran: the flow-run pod has no agent token (401), and
  `/internal/lab/run` refused every body anyway (422, its model was defined inside `create_app`). The pod now sends a
  token derived from the callback token (`lab_run_token`, accepted only by the lab endpoint), the body model is at
  module level, and a lab that cannot run adds one note to the draft instead of a flag per command with HTTP text.
- **Files.** `seo-agent/app/execution/lab.py` (`lab_run_token`, `LabUnavailable`, `LabCommandRefused`),
  `seo-agent/app/main.py` (`lab_auth`, `LabRunBody` moved), `seo-agent/app/flows/new_article.py`
  (`verify_and_capture`, `_call_lab_manager`), `seo-agent/tests/test_drafting_and_lab.py`, `.env.example`, D-144.
- **Commands (local, Python 3.13).** `pytest tests/test_drafting_and_lab.py`: 38 passed (11 new cases, one of them through
  the real FastAPI app with run-pod settings). Full seo-agent suite: 839 passed, 22 skipped, 7 failed (the LightGBM
  tests: `libomp` is missing on this Mac, a known local-only failure). `ruff check app tests`: pass. SQL tests not run (no test database).
- **Open issues / next.** Not yet seen working on the cluster: the next new article whose draft tags `verify=` commands
  shows it (run log "Lab verification: …"). Lab callbacks are kept in the seo-agent's memory, so it must stay at one
  replica (it is).
- **Manual steps.** None (no new Secret or setting).
