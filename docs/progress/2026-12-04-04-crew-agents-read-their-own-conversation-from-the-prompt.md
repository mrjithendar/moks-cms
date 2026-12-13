## Crew agents read their own conversation from the prompt cache (2026-12-04)

- **What changed.** A tool agent's loop resends its whole conversation on every call. Only the system prompt (about 1k
  tokens) was marked for prompt caching, so new_article_flow #17's researcher paid full price for 120k input tokens over
  9 calls (cache reads: 11.5k). Calls from tool agents now also mark their last message (`CallSpec.cache_conversation`,
  set by the crew LLM in `crews/common.py`; the gateway adds the marker in `llm_gateway.py` `_body`), so the next call
  reads the earlier turns from the cache. One-off calls are unchanged: they would only pay for a cache write.
- **Expected effect (estimate, not measured).** For a run like #17, about $0.25–0.30 of $0.97, mostly the researcher.
  The crew's token cap is unchanged: cached tokens still count toward it. Check after deploy: `seo_llm_usage`
  `cache_read_tokens` for the next new_article run's researcher should be most of its input.
- **Files.** `seo-agent/app/llm.py`, `seo-agent/app/llm_gateway.py`, `seo-agent/app/crews/common.py`,
  `seo-agent/tests/test_crew_calls.py`.
- **Commands (local, on master 2e27180).** `pytest tests/test_crew_calls.py tests/test_llm_gateway.py tests/test_crews.py`:
  65 passed; full seo-agent suite: 847 passed, 22 skipped, 7 failed (the LightGBM tests: `libomp` is missing on this Mac, a known
  local-only failure); `ruff check app tests`: pass. Not tried against a real model locally.
- **Manual steps.** None.
