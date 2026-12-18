## D-448 Phase 01 follow-up, batch 2: a crew waits for a model call as long as the gateway may retry it; out-of-date docs corrected (2026-12-18)

Follow-up of D-447 (batch 1). Backlog rows 32 (part) and 35 of the Phase 01 audit
([editorial-gap-analysis.md](../../engineering/editorial-gap-analysis.md)). No migration, setting, route or dependency.

- **Row 32: one model call inside a crew.** `ClaudeCrewLLM.call` (`seo-agent/app/crews/common.py`) waited a fixed 300 s
  for each model call, whatever `SEO_LLM_TIMEOUT_SECONDS` said. The gateway (`app/llm_gateway.py`) retries a timed-out
  attempt twice, so with the 240 s the cluster config sets (docs/settings/seo-agent.md) a call could take about 740 s.
  At 300 s the worker thread raised `TimeoutError` and abandoned the call, which went on running (and spending) with no
  one to take its answer.
  - `call_wait_s(llm)` is now the gateway's own worst case, `3 x timeout + 20 s` backoff, never below the old 300 s
    (a client without a gateway, such as the test model, keeps 300 s).
  - Past the wait the call is cancelled, the run records the failure and the crew stops with "model call from <agent>
    took longer than Ns" (`CrewAborted`, as an invalid model answer already did).
  - The crew's wall clock (`CREW_TIMEOUT_SECONDS`) still bounds the whole run.
- **Row 32, reviewed and kept.**
  - `RAG_MODE`: the article index is moks-rag's and always hybrid since D-119; `MoksRagIndex` forces `hybrid` and
    docs/settings/seo-agent.md already says the setting has no effect. Nothing to change.
  - Agent bounds: the Console's per-agent override allows `max_iter` up to 25 and `max_tokens` up to 64,000, while
    `SEO_CREW_MAX_ITERS` accepts 1-20. Both are documented and both are bounded by the per-run token cap. Tightening
    either could refuse or change a stored live configuration this change cannot see, so it is left to the owner.
  - `CREW_TIMEOUT_SECONDS` may still exceed `SEO_FLOW_TIMEOUT_SECONDS` (no cross-check; documented, F8). The cluster
    config sizes them by hand (flow 2700 s, crew 1200 s, per docs/settings/seo-agent.md).
- **Row 35: out-of-date docs.**
  - docs/seo/EXECUTION.md: a flow's time limit ends a run `timed_out` (not `failed`), retried where its workflow allows.
  - docs/seo/CREWS.md: the crews share the model adapter through LiteLLM (not "three crews" and a Claude adapter);
    internal linking reads article-index similarity from moks-rag (not pgvector).
  - docs/seo/REVIEW_WORKFLOW.md: the queue is the Calendar's Review queue panel (D-342); the weekly batch runs one
    optimization per article through LiteLLM (not the Message Batches API); no `ANTHROPIC_API_KEY`.
  - docs/OBSERVABILITY.md: the editorial counters that were missing (`moks_editorial_topic_validation_total`,
    `moks_editorial_publications_total`, `moks_editorial_lifecycle_out_of_order_total`,
    `moks_editorial_publication_refused_total`).
  - docs/settings/seo-agent.md: retries and timeouts are LiteLLM's, not the Anthropic SDK's; the crew wait above.
  - Code comments: `seo-agent/app/retrieval.py` and `src/lib/seo-intel/internal-links.ts` no longer say pgvector.

**Rollback.** Revert the squash commit. Nothing stored changes.

**Tests.** `seo-agent/tests/test_crew_calls.py`: the wait follows the gateway's timeout (and keeps 300 s without one);
a call past the wait is cancelled and fails the crew.
