# Agent SLO runbook (KAN-207, D-412)

What each agent SLO alert means, what to check first, and what its recovery notice says. The SLIs, formulas, windows,
exclusions and proposed targets are in [agent-slos.yml](agent-slos.yml); the rules are generated into
[prometheus-rules.yml](prometheus-rules.yml) and copied into the miniKube handoff file by `scripts/build-alerts.py`.
Targets are proposals until the site owner confirms them. None of these alerts changes what the site does: no gate is
relaxed or tightened, nothing is paused or published by an alert.

Every alert carries `severity` and `slo` only. "Unknown" (no data in the window) never fires an alert and never counts
as a pass; the Grafana dashboard shows it as "unknown (no data)".

## Flow success

`AgentSloFlowSuccessFastBurn` (warning) and `AgentSloFlowSuccessSlowBurn` (info). More of the drafting pipeline's ended
runs failed (or timed out) than the 95 % objective allows: fast burn is 6× the error budget over 6 h and 1 h, slow burn
1× over 3 d and 6 h; the slow alert is held while the fast one fires. Cancelled and budget-paused runs and retried
attempts are not counted.

1. The agent's runs in the admin (details under `/admin/seo/agent/runs/`): the newest failed and timed-out runs and their errors, by flow.
2. A model or prompt change in the last day? Compare with the baseline (`npm run slo:eval`, below) before anything else.
3. A dependency down (LiteLLM, the Lab, the database)? The SeoAgentDown, LiteLlmBudget and Lab alerts say so.

Recovery: the notice arrives when the short window's error ratio is back under the threshold, or when too few runs ended
to judge (fewer than 3). Check that runs succeed again before closing.

## Queue age

`AgentSloQueueAgeHigh` (warning). An item has waited more than 6 h in a stage the agent works on (article_research,
article_drafted, images_generated). Items waiting for a person (ready_for_review) or the publishing policy are excluded.

1. Calendar: the item's pipeline note and its newest run.
2. The agent's queue: Lab queue alerts, the workflow's concurrency limit, the editorial emergency control (Drain or Stop
   holds work on purpose; EditorialEmergencyModeNotNormal says so).

Recovery: the oldest waiting item is younger than 6 h, or none waits.

## Stage latency

`AgentSloStageLatencyP95High` (warning). The 95th percentile of a drafting flow step's duration was over 600 s for an
hour (at least 5 steps). Waiting for a slot or a retry is not a step.

1. Grafana, Agent SLOs: the per-step panel shows which flow and step is slow.
2. A slower model or a larger prompt? The candidate comparison reports latency p95 against the baseline.
3. A tool or the Lab slow to answer (seo_lab_service_wake_seconds, MCP durations)?

Recovery: the hour's p95 is back under 600 s, or fewer than 5 steps ran in the hour.

## Cost per draft

`AgentSloCostPerPublishedDraftHigh` (info). The agent's drafting LLM cost over 7 days divided by posts published in those
7 days is over $1.50 (at least 3 published). Ask the Blog and reports are excluded. No published post means unknown,
not an infinite cost.

1. The LLM usage ledger (seo_llm_usage) and `seo_llm_cost_usd_total` by purpose over the week.
2. Regenerations and rejected drafts spend without publishing: a spike there raises this ratio.

Recovery: the 7-day ratio is back under $1.50.

## Evidence coverage

`AgentSloEvidenceCoverageFastBurn` (warning) and `AgentSloEvidenceCoverageSlowBurn` (info). Fewer Lab runs than the 90 %
objective carry signed evidence (D-408): rejections are up. Runs with signing switched off (no SEO_LAB_EVIDENCE_KEY) are
excluded, so an unset key shows as unknown, not as 0 %.

1. Settings → AI & SEO → Lab, Signed evidence: the refusal reasons of the week.
2. LabEvidenceRejected-style reasons (digest, key, revision) point at the Lab image or the key.

Recovery: the short window's rejection ratio is back under the threshold, or too few Lab runs to judge.

## Routing

Alertmanager (cluster repository) should group these alerts by `alertname` and `slo`, with `send_resolved: true` on the
site's webhook receiver, so each SLO gives one notification per state change and a recovery notice. The site's webhook
(`/api/alerts/alertmanager`, D-374) drops copies of the same notification for 10 minutes and prints the `recovery`
annotation on resolved notices.

## Delivery tests

`src/lib/slo/delivery.ts` renders the notifications a simulated timeline produces (tests/slo-alert-delivery.test.ts).
By default it is a dry run: nothing is sent. It sends only when `ALERT_TEST_CHANNEL` names an approved test channel and
the caller passes a sender; there is no default sender, so CI never sends. The admin's "Send test alert" (D-396) is the
way to test the real email path.

## Candidate against baseline

`npm run slo:eval` compares the baseline (docs/slo/eval-baseline.json) with each candidate fixture on the same cases and
writes [evaluation/comparison.md](evaluation/comparison.md) with sample counts. Gates are in
[eval-thresholds.json](eval-thresholds.json). A candidate with a new factual failure, a critical miss or a latency or
cost rise past its threshold fails; too few samples is inconclusive. To compare a real candidate, record its answers,
scores and operations in the same fixture shape from runs the owner starts under a budget; CI never calls a model.

## Rollback

Restore the previous `agent-slos.yml`, `eval-thresholds.json` and `eval-baseline.json` (git revert of the change), run
`npm run slo:rules` and `python3 scripts/build-alerts.py`, and copy the handoff file into the cluster repository as
usual. Evaluation results (docs/slo/evaluation/) and the labelled cases are kept. The publishing and quality gates are
not part of these files and are unchanged by a rollback.
