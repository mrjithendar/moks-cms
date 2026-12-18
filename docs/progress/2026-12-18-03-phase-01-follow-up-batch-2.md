## Phase 01 follow-up, batch 2 (D-449, 2026-12-18)

### What changed

- `seo-agent/app/crews/common.py`: `call_wait_s`; a crew waits for one model call as long as the gateway may retry it
  and cancels the call past that (backlog row 32).
- Docs corrected (row 35): docs/seo/EXECUTION.md, docs/seo/CREWS.md, docs/seo/REVIEW_WORKFLOW.md,
  docs/OBSERVABILITY.md, docs/settings/seo-agent.md; comments in `seo-agent/app/retrieval.py` and
  `src/lib/seo-intel/internal-links.ts`.
- Docs: D-449; phase-01-reconciliation.md batch 2 rows.
- No migration, setting, route or dependency.

### Commands and results (local, 2026-12-18)

- seo-agent: `ruff check app tests` passed; `mypy app` no issues; `pytest -q tests/test_crew_calls.py tests/test_crews.py
  tests/test_agents.py` passed (two new tests). Full suite: CI.

### Open issues

- Agent bound mismatch (Console up to 25 turns, env 1-20) and crew vs flow time limits: owner decision (D-449).
