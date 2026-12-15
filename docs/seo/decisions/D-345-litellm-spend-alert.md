## D-345 LiteLLM spend alert (Phase 02, 2026-12-15)

- **Why.** LiteLLM enforces the model budgets (D-110). When its team or a key reaches its maximum, every model call
  fails: research, writing, validation and images. On 2026-12-15 the team budget stood at $84.51 of $100 with no reset
  period, at about $54 a week. Nothing warned anyone: the admin banner shows only on admin pages, `SeoLlmBudget80`
  watches a metric nothing emits (Phase 01 G-OBS-2), and the Prometheus rules are not applied (G-OBS-1). The owner
  asked for a spend alert.
- **What.** `src/lib/seo-agent/llm-spend-alert.ts`, called from the web worker's tick:
  - every 15 minutes one replica claims the round (a conditional update of the `setting` row `llm_spend_alert`) and
    reads the budgets the agent reports (`GET /llm-status`). It only reads: no budget, maximum or reset is changed.
  - each budget with a maximum (the team; each key that has one) is emailed once per threshold, at the highest one
    crossed, through the existing editorial alert mail (`sendSeoAlert`). Default thresholds 80, 90, 95 and 100 %
    (`LLM_SPEND_ALERT_THRESHOLDS`). 80 % first so a budget already past it is reported on the first check; 90 and 95 %
    leave time to act; 100 % says calls are now refused.
  - a failed email leaves the threshold unsent, so the next round tries again; when spend falls below a threshold (a
    reset or a raised maximum) it is armed again; when the agent cannot report, nothing is sent and the last reading
    is kept.
  - the reading is kept in the row and exported from the database by every replica as `moks_llm_budget_*` gauges, with
    rules `LiteLlmBudget80`, `LiteLlmBudgetSpent` and `LiteLlmSpendCheckStale` for when the rules are applied.
- **Not done.** `SeoLlmBudget80`/`SeoLlmBudgetReached` are left as they are (they belong to the site's own budget,
  G-OBS-2). No migration: the state is one `setting` row. Rollback: revert; the row is ignored.
