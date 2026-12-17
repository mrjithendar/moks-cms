## Recover interrupted flows and replay one stage safely (D-411, KAN-206, 2026-12-17)

- Failures are classed transient, terminal or ambiguous. Only transient ones follow the retry policy (bounded,
  jittered backoff, a per-run retry budget); ambiguous effects are reconciled before anything runs again, and one
  nobody can confirm waits for a person.
- A stage ledger (input digest, idempotency key, attempt) lets a resumed run reuse finished stages; changed input
  invalidates that stage, the later ones and the article's Lab evidence. Nothing is deleted.
- Per-provider LLM circuit breaker with failover only to an approved alias; other providers keep working.
- Admin stage replay and reconcile API routes, audited; a replayed draft makes the old approval stale, so it cannot
  publish. Alerts SeoFlowNeedsReconciliation, SeoLlmCircuitOpen, SeoFlowRetryBudgetExhausted.
- Off by default (`FLOW_RECOVERY=false`, `LLM_CIRCUIT_BREAKER=false`). Migration 0122 (additive), rollback in
  `src/db/rollback/`. Rollback: stop automatic retries, keep checkpoints, leave uncertain attempts to reconciliation.
