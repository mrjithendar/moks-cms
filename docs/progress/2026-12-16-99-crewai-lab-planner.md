## One Lab planner for CrewAI flows, with real results back to the writer (D-409, KAN-196, Phase 23, 2026-12-16)

- `seo-agent/app/flows/lab_plan.py` (new): one plan per Lab check for draft_topic_flow, capture_output, the Git
  import check and reverify_published_flow (target linux-lab, recipe per block, unsupported tools, run budget);
  writer feedback from the Lab's real exit codes and redacted output while an attempt remains; invalidation of
  records whose command changed; countersign of each run's signed evidence (D-408); stale revisions refused.
- Hooks: `lab_verify.py` (plan on the step, invalidation, capture checksums, countersign before the records),
  `draft_topic.py` (feedback in `validate_draft`, `MAX_CORRECTIONS`). Editorial automation is unchanged: no publish,
  schedule, approval, queue or settings change; find_content_topics_flow untouched.
- Tests: `seo-agent/tests/test_lab_plan.py` (16: a passing draft, a wrong command, an unsupported tool, a stale
  revision, a retry, an exhausted budget, and no editorial writes); `tests/test_contract.py` covers the new client call.
  Full seo-agent suite before the contract fix: 2328 passed, 1 failed (the contract test, fixed); ruff and mypy clean.
- Depends on Phase 21 for pinned recipes (`execution/lab_recipes.py`, used when present) and on Phase 20 for routing.
