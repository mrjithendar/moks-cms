## D-394 Read-only AI cost attribution per article, topic, flow, model, crew agent and failed work (KAN-159, 2026-12-16)

- **Why.** Requirement 19 of the enterprise hardening epic (KAN-158). The only per-article figure (D-351, Results)
  summed `seo_flow_runs.cost_usd` over runs linked by `calendar_ids` or `article_ids`. That undercounted: a retried
  run keeps only its latest attempt in `cost_usd` (earlier ones are in `attempts[].cost_usd`); runs linked through the
  item's topic or draft, and runs started by another run (`parent_run_id`), were left out; Lab research cost reached
  the run's total but never the per-call ledger, so it was invisible by model and in any reconciliation with LiteLLM.
- **Decision.** One read-only module, `src/lib/editorial/costs.ts`:
  - **A run's cost** is the larger of what the run recorded (`cost_usd` plus its earlier attempts', the agent's own
    total) and what `seo_llm_usage` booked to it. Larger, not the sum: both describe the same calls. Whatever is only
    on the run's record (calls never booked, Lab research before this change) is shown as "not in the ledger".
  - **An article's lineage** is every run linked to the Calendar item, to any topic candidate of it, to its post, or to
    any of its drafts, and every run those started (any depth). Its cost is the sum of those runs' costs plus calls
    booked to one of its drafts outside any run. Failed, timed-out and cancelled runs count in full; their cost and
    retried attempts' cost are reported as failed work.
  - **Unattributed**: a run with no Calendar item, topic, article or draft, not started by a run that has one
    (site-wide jobs, reports, discovery before a topic exists). Calls booked to no flow run (news runs, Ask, older
    calls) are shown apart. Both still count by flow, model and agent.
  - **Crew**: the ledger records the crew agent (its key), not the crew, so the breakdown is by crew agent; Lab
    research shows as `lab_research`, a flow's own calls as `flow`.
  - The seo-agent books one `seo_llm_usage` row per Lab research run in `POST /internal/lab/research` (purpose and
    agent `lab_research`, the lab's LiteLLM alias as model, the CLI's reported cost, the flow run's id). A run that
    reported neither cost nor tokens (never started) books nothing; a failed run that spent books with outcome
    `error`. A crew's tool still refuses over its token cap before the lab is asked, so a refused call books nothing.
    A booking failure is logged and never loses the answer.
- **Reconciled daily against LiteLLM (read-only).** A worker round once a day (`claimRound` on the `llm_cost_drift`
  setting row, one replica) takes the LiteLLM spend the D-345 spend check last stored (the team budget, else the keys
  added up) and compares its growth since the previous day's reading with the ledger's cost booked between the two
  reading times. A budget reset, a change of scope or a fall in spend between the readings marks the day not
  comparable. The last 31 points stay in the row (no migration for it). Nothing calls LiteLLM's write APIs and no
  budget changes ("Leave budget for now", the owner, 2026-12-15).
- **Where it shows.** A Calendar item's details gain an "AI cost" section (expandable, after Execution history). The
  Results section gains an expandable "AI cost" section for the chosen period; its per-row AI cost uses the same rule.
  No new menu item, tab or page.
- **Observability.** `moks_llm_cost_drift_usd{scope}`, `…_litellm_usd`, `…_ledger_usd`, `…_comparable` and
  `…_timestamp_seconds`, from the database; one `llm_cost_drift` log line per comparison.
- **Migration 0117.** Two partial indexes for the lineage lookups (`seo_flow_runs.parent_run_id`,
  `seo_drafts.calendar_id`). Additive; rollback `src/db/rollback/0117_cost_attribution_indexes.down.sql`.
- **Limits.** A run linked to several items counts fully in each, so items' figures can add up to more than the
  period. Per-model and per-agent figures cover booked calls only. Lab research before this change is only on the
  runs' records. Transcripts (`seo_flow_run_calls`) are pruned and are not used.
- **Tests.** `tests/editorial-costs.test.ts` (lineage with retries, failed, topic, draft, child runs and Lab research;
  the sum of booked calls; no runs; the period overview with an unattributed run and calls outside runs; drift
  snapshot, comparison and reset; the daily round and its metric; the migration's rollback; the Calendar section).
  `tests/editorial-feedback.test.ts` (an article's writing cost includes a retried attempt and a child run).
  `seo-agent/tests/test_lab_research.py` (booking, failed and never-started runs, outside a cap, refused over a cap).
- **Rollback.** Revert the pull request. The Lab research rows already booked stay in `seo_llm_usage` (correct
  spend), the `llm_cost_drift` setting row is harmless, and the 0117 indexes can stay or be dropped with the rollback
  file.
