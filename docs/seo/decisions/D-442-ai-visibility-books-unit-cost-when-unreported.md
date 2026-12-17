## D-442 AI visibility books the approved unit cost when LiteLLM reports none (KAN-223, KAN-188 item 43, 2026-12-17)

- **Why.** A paid AI visibility run spends from an admin-approved budget (D-428). When LiteLLM answered without the
  `x-litellm-response-cost` header, the answer was booked at $0, so the approved cap stopped counting and a run could
  spend past it without the CMS noticing.
- **What changed.** `src/lib/seo-intel/ai-visibility.ts`: an answer carries `costKnown`; when LiteLLM gave no cost, the
  run books the approved unit cost for that assistant (or the reported cost, if higher) against the budget and its
  remaining amount. What LiteLLM reported is still stored as reported on the answer and in `seo_llm_usage`.
- **Not changed.** No migration, no setting. DataForSEO answers keep the cost DataForSEO returns.
- **Tests.** `tests/seo-ai-visibility.test.ts`: two answers without a reported cost spend 2 × the approved $0.10
  (fails on master with $0).
- **Rollback.** Revert the commit.
