## An email when the SEO agent stays down and the site falls back to the legacy path (Phase 02, G-RUN-7, 2026-12-16)

Phase 01 backlog row 8 (P1, owned by Phase 02). When the agent stops answering, `orchestrator()` switches to the legacy
path by itself: calendar drafts stop starting (`startDueDrafts` returns 0) and scheduled posts are published inline by
the web worker. The only sign was the status line on the SEO agent settings page. The existing Prometheus rule
`SeoAgentDown` watches the agent's own scrape target, but the rules are not applied in the cluster and there is no
Alertmanager, so nothing reached anyone.

- `src/lib/seo-agent/agent-down-alert.ts` `agentDownAlertTick`: every 55 seconds (one replica per round, through
  `claimRound` from #589) it reads `agentStatus()`, the same cached answer `orchestrator()` uses, and keeps what it saw
  in the `seo_agent_health` setting row. It changes nothing about the agent.
  - After the agent has been up once, and then down for 10 minutes in a row in "auto" mode, one email goes to the
    editorial alert recipients (`sendSeoAlert`), naming what stops on the legacy path and linking the SEO agent page.
  - When it answers again after an outage that was emailed, one email says so.
  - `SEO_ORCHESTRATOR=legacy` or `=crewai` is a decision, not an outage: nothing is sent. A deployment that has never
    found an agent sends nothing. A failed email is tried again next round.
- `src/lib/scheduler.ts`: the worker loop runs it after the spend check.
- `src/lib/metrics.ts`: `moks_seo_agent_up{mode}`, `moks_seo_agent_down_seconds{mode}` and
  `moks_seo_agent_check_timestamp_seconds`, read from the row so every replica exports the same values.
- `docs/seo/prometheus-alerts.yml`: `SeoAgentLegacyFallback` (the web app has used the legacy path for over 10 minutes,
  which also covers an agent pod that is up but unreachable, or a missing `SEO_AGENT_TOKEN`) and
  `SeoAgentHealthCheckStale`; `alerts-for-minikube-repo.yaml` regenerated (26 rules).
- Tests: `tests/agent-down-alert.test.ts`, 9 cases (one email per outage and one on recovery; no email for a short
  gap, a deployment without an agent, or a forced path; a failed email retried; one replica per round; nothing stored
  but the state; a status read failure changes nothing).
- No migration: one `setting` row. Rollback: revert; the row is then unused.

### G-RUN-3, re-checked live on 2026-12-16 (no code change)

The Phase 01 finding called three calendar items "contradictory". Read against the status table that `moveTo` and
`reconcileCalendar` apply (`calendar-status.ts`, D-188), none is:

- Two items at `validation_failed` with status `drafting`: the table sends a failed check back to "drafting" (back with
  whoever corrects it). They are re-checked by themselves when their post is saved after the failure
  (`pipeline.ts`, the `validation_failed and p.saved_at > c.pipeline_at` branch), so a person's edit recovers them.
- One item at `research_failed` with status `approved`, planned for 2026-12-18 15:00: the table sends a stopped
  research run back to "approved". Recovering it means a new research run, which spends model budget, so it belongs
  with backlog row 5 (bounded automatic retries), which is held until the owner decides on the LiteLLM budget.

No hand edit was made. Stuck-item emails stay off live because the owner has not set a threshold (`stuck_alerts`
`afterHours` is null); that is the owner's setting.
