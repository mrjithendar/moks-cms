## D-378 Every raw discovery candidate gets one decision, and a run that does not add up fails (KAN-169, 2026-12-16)

- **Why.** Enterprise hardening requirement 03 (Jira KAN-169, epic KAN-158): explain every rejected topic and every
  zero-result discovery run. A run's funnel (D-304) counted candidates per step, but kept only 20 example drops, did not
  say which candidate went where, and the ledger clamped a mismatch to 0 (`unaccounted = max(0, …)`), so a step that
  counted a candidate twice was hidden. A run that made nothing said so only through each source's note.
- **What changed.**
  1. Vocabulary (`src/lib/editorial/discovery-decisions-policy.ts`, `find_content_topics.py DECISIONS`): `created`,
     `merged_into`, `duplicate_of`, `seen_before`, `already_covered`, `no_demand`, `unusable`, `over_cap`,
     `source_error`, each with the rule that decided it, a target (topic id, candidate key, article) and its inputs.
     `over_cap` and `source_error` are in the vocabulary with no rule producing them today (no per-run cap; a failing
     source keeps what it already answered).
  2. The flow keys each raw candidate (`candidateKey`: source kind, item and words; the same on a replay) and decides
     what it drops itself (no usable title, no demand, a duplicate of another candidate). `saveCandidates` now runs in
     one transaction and decides each candidate it stores; both go to `seo_discovery_decisions` (migration 0111),
     idempotent on `(run_id, candidate_key)`: a replayed callback adds no row and the first decision stands.
  3. Accounting is signed and checked twice. The flow's `accounting_of`: the funnel's steps must equal the raw count,
     each raw candidate must have exactly one decision, and no decision may name an unknown candidate. `/finish`: the
     rows recorded must equal the funnel's raw count. A failure makes the run outcome `accounting_error` (sync status
     `failed`, error "Accounting error: …"), counts `seo_discovery_accounting_errors_total`, and alerts
     (`SeoDiscoveryAccountingError`).
  4. A run that made no new topic records why per source (`ledger.zeroResult`): off, not due, provider limit, failed,
     asked and returned nothing, or found candidates that were all filtered, with the counts by decision.
  5. Calendar → Discovery → a run's Details: the ledger sentence, "Why no new topic", and "Every candidate", grouped by
     decision, filterable by one decision, 25 a page read from the server (`ddec`, `dpage`); titles are text. MCP
     `list_flow_runs` / `get_flow_run` carry `discovery_decisions` and `discovery_accounting`. Metric
     `seo_discovery_decisions_total{decision}`.
  6. Retention: the daily retention tick deletes decisions older than 30 days; the run's counts stay on its sync record.
- **Compatibility.** Additive. An older agent sends no keys or decisions: nothing is recorded and `/finish` checks
  nothing more than before. An older web app returns no decisions: the flow checks the funnel only and records no
  decision counts. Zod drops unknown fields, so either side can deploy first.
- **Not changed.** What discovery finds, keeps or drops; validation, ranking and scheduling; the finder stays paused
  in production (the owner's choice), and nothing here starts it.
- **Rollback.** Revert the PR; `src/db/rollback/0111_discovery_decisions.down.sql` drops the table (manual).
