## D-253 The Editorial Quality Reviewer gets the long-output cap (2026-12-14)

- **Why.** The Quality Reviewer had a fixed `max_tokens=8192`. On a long draft its answer (every issue with a quote,
  the problem and a fix, plus the unsupported claims) did not fit: the call ended with "truncated: output cut off at
  max_tokens=8192", and unsupported claims, technical accuracy and editorial review all came back "unverified". The
  draft could not pass its checks whatever its text said. Seen live on "Building the Self-Installing Lab" (Git
  article, lifecycle event 423, 2026-12-13).
- **Change.** `quality_reviewer` is a long-output agent (`long_output=True`, no fixed `max_tokens`), like the writer:
  its cap is `CREW_LONG_OUTPUT_MAX_TOKENS` / `crew_long_output_max_tokens` (default 16,000). No new setting and no new
  number; the per-run token cap still applies.
- **Not changed.** The researcher and the strategist keep 8,192. A draft that is longer still can be cut off again;
  reviewing a long draft in sections would be a separate change.
- **Tests.** `test_agents.py::test_quality_reviewer_gets_the_long_output_cap`.
