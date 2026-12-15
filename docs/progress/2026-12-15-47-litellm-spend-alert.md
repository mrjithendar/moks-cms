## LiteLLM spend alert (Phase 02, D-345, 2026-12-15)

The owner asked for a spend alert after the LiteLLM team budget reached $84.51 of $100 (no reset period).

- `src/lib/seo-agent/llm-spend-alert.ts`: every 15 minutes (one replica per round) the worker reads the budgets from
  the agent's `GET /llm-status`, read only, and emails the editorial alert recipients once per threshold crossed
  (80, 90, 95, 100 % by default; `LLM_SPEND_ALERT_THRESHOLDS`). Failed emails are retried next round; thresholds re-arm
  when spend falls.
- `src/lib/scheduler.ts`: the check runs at the end of the worker tick, errors logged.
- `src/lib/metrics.ts`: `moks_llm_budget_used_ratio{scope}`, `moks_llm_budget_spend_usd`, `moks_llm_budget_max_usd`,
  `moks_llm_spend_check_timestamp_seconds` from the stored reading.
- `docs/seo/prometheus-alerts.yml` (and the generated combined file): `LiteLlmBudget80`, `LiteLlmBudgetSpent`,
  `LiteLlmSpendCheckStale`.
- Docs: D-345, `docs/seo/COSTS.md`, `docs/settings/environment.md`.
- Tests: `tests/llm-spend-alert.test.ts` (13): first check past 80 % sends once; the next threshold sends again; one
  check per interval across replicas; a failed or throwing email is retried; re-arming after spend falls; the agent
  down sends nothing and keeps the last reading; keys without a maximum are skipped.
- No migration; no LiteLLM setting, budget or key is changed.
