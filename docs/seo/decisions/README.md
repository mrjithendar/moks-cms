# SEO intelligence platform: decisions and deviations

Each entry: what the brief asked, what the repository actually has, what was done and why.

One decision per file, so two pull requests never edit the same file. This folder replaces the single
`docs/seo/DECISIONS.md` (split on 2026-12-13 by `scripts/split-docs.mjs`, text unchanged).

## Layout and naming

- `D-NNN-<slug>.md`: one decision. `NNN` is the decision number padded to three digits (D-21 is
  `D-021-….md`) so `ls` lists them in order; `<slug>` is the title in lowercase words joined by `-` (60 characters
  at most). The number is the id used everywhere else (code comments, migrations, commit messages: "D-21").
- The file starts with the heading `## D-NN Title (context, YYYY-MM-DD)`, written as before (no padding in the
  heading), then the text.
- A reference such as "docs/seo/DECISIONS.md D-21" in older code and docs means the file `D-021-*.md` here.

## Adding a decision

1. `git fetch origin` and take the next free number: one more than the highest in
   `git ls-tree --name-only origin/master docs/seo/decisions/` (or in `npm run docs:index -- decisions`).
   Numbers taken by open pull requests are not visible there; if two pull requests pick the same number, the one
   merged second must renumber.
2. Add `docs/seo/decisions/D-NNN-<slug>.md` starting with `## D-NNN Title (…, YYYY-MM-DD)`. Do not edit
   `docs/seo/DECISIONS.md`: it is only an index and lists no entries.
3. Re-fetch master right before pushing and renumber if the number was taken meanwhile. CI (the "repository checks"
   hygiene job, `scripts/check-doc-ids.mjs`) fails when two files claim the same number, when a file name and its
   heading disagree, or when an entry is added to the old single file.

To change a decision later, edit its file (or add a new decision that supersedes it and say so in both).

## Viewing them in order

- `ls docs/seo/decisions` (number order), or
- `npm run docs:index -- decisions`: a table of number, date and title printed to stdout (nothing is written).

## Version blocks of the old single file

The old file grouped the first decisions under version headings; they are kept here, with the first decision of each:

- D-01 onward: v1 (the first brief).
- D-21 onward: v2 (branch `feature/seo-v2-drafts-review-ui`, from `feature/ai-seo-intelligence-platform` @ `ee8ab6c`)
- D-41 onward: v3 (branch `feature/seo-v3-orchestration`, from master `b08d54a`)
- D-54 onward: v4 (branch `feature/seo-v4-crewai-mcp`, from master `7ac533f`)
- D-66 onward: v5 (branch `feature/seo-v5-ml-rag`)

The old file also held D-128 twice, word for word (a restore after a conflict resolution, #280); it is one file here.
Numbers D-125, D-129, D-133, D-135–D-137, D-186 and D-187 have no entry (taken by work that recorded none).

## Model and recipe optimisation: paired comparison against a pinned baseline, review, versioned rollout (D-425, 2026-12-17)

- `src/lib/model-optimisation/` (new): `families.json` (task families and their configuration owners), `compare.ts`
  (hard gates, sample size, ranking), `adapters.ts` (pairs from Phase 28 fixtures and Phase 39 Lab outcomes),
  `store.ts` (baselines, measurements, reviews, rollouts, reversal, stop trials); `setRuntimeValue` in runtime settings.
- Migration 0134 (`model_opt_baseline`, `model_opt_measurement`, `model_opt_recommendation`, `model_opt_rollout`) with
  rollback; LiteLLM settings section and `/api/admin/model-optimisation`. `MODEL_OPT_TRIALS` off by default.

## Lab cost per successful verification: reconciled ledger, forecasts against a baseline, pre-approval panel (D-424, 2026-12-17)

- `src/lib/lab-cost/` (new): ledger (accrued, settled and forecast kept apart; partial invoice lines counted once),
  units and cost per success, baseline and candidate forecasts with time-separated error, pre-approval panel.
- Migration 0133 (`lab_cost_run_link`, `lab_cost_invoice`, `lab_cost_invoice_line`, `lab_cost_forecast`) with
  rollback; Lab settings page sections and `/api/admin/lab/costs`. `LAB_COST_FORECAST` off by default.
## Measured AI search visibility and reviewed GEO / AEO suggestions (D-428, 2026-12-17)

- `src/lib/seo-intel/ai-geo/`: `classify.ts` (mention types, canonical citations, invented citations, ambiguous names),
  `visibility.ts` (recomputed rates with denominators), `recommend.ts` (suggestions, ranking-promise guard),
  `store.ts` (query sets, budget approvals, observations), `settings.ts`.
- Migration 0137 (`seo_ai_query_set`, `seo_ai_query_set_item`, `seo_ai_budget_approval`, `seo_ai_collection_run`,
  `seo_ai_observation`); rollback `src/db/rollback/0137_seo_ai_geo.down.sql` keeps observations.
- `ai-visibility.ts` job needs a reviewed query set and an approved budget; API `/api/admin/seo/ai-visibility/geo`;
  AI visibility page section "Measured visibility". Tests: `tests/seo-ai-geo.test.ts`.
## Articles drafted from Lab experiment evidence, held while the evidence changes (D-434, 2026-12-17)

- `src/lib/lab-experiments/article/evidence.ts` (new): the experiment's evidence for a Calendar item (facts with
  references, projections as estimates, inconclusive results, cost reconciliation, teardown), the save check and the
  publication hold. `seo-agent/app/flows/experiment_evidence.py` (new): writer input and writing checks.
- `publicationEligibility` holds a Lab-backed article (`lab_evidence`) and always asks a person. `LAB_EVIDENCE_DRAFTS`
  off by default (rollback). No migration. Tests: `tests/lab-article-evidence.test.ts`,
  `seo-agent/tests/test_experiment_evidence.py`.

## Watermarked export bundles and a downloadable evidence report for Lab publications (D-433, 2026-12-17)

- The Phase 37 bundle links only approved MOKS-Labs branded copies at the current branding and revision, refuses
  private, signed and embedded media and an unearned "Verified by MOKS-Labs", and lists what to regenerate.
  `?report=<id>` on the publication route serves a self-contained, branded evidence report. Tests:
  `tests/lab-publication.test.ts`.

## MOKS-Labs mark on Lab recordings and clips through one bounded FFmpeg pass (D-432, 2026-12-17)

- The CMS draws and places the mark; the Lab Manager's FFmpeg pass overlays it, strips metadata and checks every frame;
  the CMS checks again and approval publishes only branded copies. Tests: `seo-agent/tests/test_lab_brand_motion.py`,
  `tests/lab-media.test.ts`.

## MOKS-Labs branding settings with live preview in the Lab settings section (D-431, 2026-12-17)

- Settings → AI & SEO → Lab → "MOKS-Labs branding": every setting, live previews on light and dark desktop and phone
  frames, saved versions with rollback; admin only, audit-logged. Tests: `tests/lab-brand-settings-section.test.tsx`.

## MOKS-Labs watermark pipeline: branded public copies, private masters (D-430, 2026-12-17)

- `src/lib/lab-brand/` (new): versioned branding settings, adaptive mark, placement that avoids protected areas,
  pixel-checked still, SVG and GIF derivatives. Approval publishes only branded copies; masters stay private.
- Migration 0139 (`lab_brand_settings`, `lab_media_derivative`) with rollback; API `/api/admin/lab/brand`, media
  action `rebrand`; "Verified by MOKS-Labs" only for signed evidence. Tests: `tests/lab-brand.test.ts`.

## Distribution of approved content across channels, with per-channel approval and attribution (D-429, 2026-12-17)

- `src/lib/distribution/`: `config.ts` (availability, off unless configured), `channels.ts` (previews, campaign links,
  safe media, digest), `adapters.ts` (LinkedIn, X, newsletter, RSS, GitHub over injected `fetch`), `store.ts`
  (approval, dispatch, reconciliation, rollback), `attribution.ts` (receipts, GA4 referrals, limits), `view.ts`.
- Migration 0138 (`content_distribution`, `content_distribution_receipt`, `content_distribution_suppression`); rollback
  `src/db/rollback/0138_content_distribution.down.sql` keeps receipts.
- Promotion settings → Distribution; API `/api/admin/seo/distribution` (+ `/deliveries`, `/attribution`); job
  `content_distribution`. Tests: `tests/content-distribution.test.ts`.

## Pages that need attention: ranking changes, content decay and overlapping search intent (D-427, 2026-12-17)

- `src/lib/seo-intel/attention/`: `detect.ts` (pure detector), `store.ts` (scan, issues, accepted refresh windows),
  `settings.ts` (pause, thresholds), `algorithm-changes.json` (reviewed list, empty).
- Migration 0136 (`seo_attention_scan`, `seo_attention_issue`); rollback `src/db/rollback/0136_seo_attention.down.sql`.
- `recommendations.ts` and the `outcomes` job; API `/api/admin/seo/attention` and `/scan`; Recommendations section.
- Tests: `tests/seo-attention.test.ts`.

## A create-mode push parks a Git draft that has no calendar item (D-369, 2026-12-16)

- `src/lib/post-files.ts` `pushPostFile`: `createOnly` on a draft or review post with no calendar item parks it.
- `src/lib/editorial/git-import.ts`: parked reason `create_push`.
- `src/app/api/v1/posts/by-path/[collection]/[slug]/route.ts`, `docs/EDITOR.md`, user guide: the `exists` answer.
- Tests: `tests/editorial-git-parked.test.ts`.

## Every draft sent as a file counts as a Git article (D-371, 2026-12-16)

- `src/lib/post-files.ts` `pushPostFile`: an unchanged push of a draft with no calendar item parks it (`parkFromFile`).
- `src/lib/editorial/git-import.ts`: parked reason `unchanged_push`.
- `docs/EDITOR.md`, user guide: the `unchanged` answer.
- Tests: `tests/editorial-git-parked.test.ts`.

## Published articles from the site's repository count as Git articles (D-373, 2026-12-16)

- `src/lib/editorial/git-import.ts` `recordPublishedGitItem`: a published post from a file gets a Git item at Published,
  or its existing item is retagged `git` (`source_before` kept).
- `src/lib/post-files.ts` `pushPostFile`: the `exists`, `skipped` and `unchanged` answers of a published post record it.
- `src/lib/calendars/sync.ts`: an item recorded at Published adds no event to the connected calendar.
- `docs/EDITOR.md`, user guide: the `exists` and `skipped` answers.
- Tests: `tests/editorial-git-parked.test.ts`.

## Alertmanager emails Prometheus alerts through the site (D-374, 2026-12-16)

- `src/app/api/alerts/alertmanager/route.ts`, `src/lib/alerts/alertmanager.ts`: bearer-token webhook
  (`ALERTMANAGER_WEBHOOK_TOKEN`, unset = 404), one email per notification through `sendSeoAlertResult`, copies within
  10 minutes dropped, 503 on a failed send so Alertmanager retries.
- `src/lib/metrics.ts`: `moks_alertmanager_notifications_total{outcome}`.
- `docs/OBSERVABILITY.md`, `docs/settings/environment.md`, `.env.example`.
- Tests: `tests/alertmanager-webhook.test.ts`.

## Backups start over MCP, and a release no longer cuts a running backup (D-375, 2026-12-16)

- `src/lib/drain.ts`, `src/instrumentation.ts`, `src/lib/jobs.ts`, `src/lib/scheduler.ts`: graceful stop on SIGTERM
  with `NEXT_MANUAL_SIG_HANDLE` (worker only), capped by `WORKER_DRAIN_SECONDS`.
- `src/lib/seo-agent/callbacks-mcp.ts`, `internal-server.ts`, `seo-agent/app/mcp/site_tools.py`: `start_backup`,
  `list_backups`, `get_backup`.
- `docs/BACKUPS.md`, `docs/seo/MCP.md`, user guide, the `cms:write` scope's description.
- Tests: `tests/drain.test.ts`, `tests/mcp-backups-callbacks.test.ts`, `seo-agent/tests/test_mcp.py`.

## One content decision for every topic and article: create, update, merge, expand, refresh or retire (D-386, 2026-12-16)

- `src/lib/editorial/decision.ts` (new, pure rules and the mapping from the five existing vocabularies),
  `decision-store.ts` (new: storage, the maintenance scan's article decisions, propose / confirm / dismiss),
  `seo-agent/app/topic_ranking.py` (`CONTENT_DECISION_OF_STRATEGY`, `decision_of`).
- `src/lib/editorial/topic-flows.ts` (`validationResultCallback` stores the topic's decision), `maintenance.ts`
  (`runContentMaintenance` refreshes article decisions), `src/lib/metrics.ts`, `src/lib/seo-agent/callbacks-calendar.ts`
  and `seo-agent/app/mcp/calendar_tools.py` (`list_calendar`).
- `src/app/api/admin/editorial/items/[id]/decision/route.ts` (new), `src/components/editorial/workspace/DecisionPart.tsx`
  (new), `RecordDetails.tsx`, user guide.
- Migration `0112_content_decisions.sql`, rollback `src/db/rollback/0112_content_decisions.down.sql`.
- Tests: `tests/editorial-decision.test.ts`, `seo-agent/tests/test_topic_ranking.py`.

## A topic that asks the same as an existing article, topic or calendar entry is not written twice (D-385, 2026-12-16)

- `src/lib/editorial/intent.ts` (new) and `seo-agent/app/intent.py` (new): intent signature and overlap rules, version
  `intent-v1`; shared fixture `seo-agent/tests/fixtures/intent_overlap.json`.
- `src/lib/editorial/topic-flows.ts` (`validationResultCallback`, `intentTargets`, `calendarEntries`),
  `opportunity.ts` (checks), `discovery.ts` (`saveCandidates`), `discovery-decisions-policy.ts`
  (`same_search_intent`), `src/lib/metrics.ts`, `src/components/editorial/TopicItem.tsx`.
- `seo-agent/app/flows/validate_calendar_topic.py`: `overlaps` in results, intent hints for the strategist.
- Tests: `tests/editorial-intent.test.ts`, `seo-agent/tests/test_intent.py`, `seo-agent/tests/test_validate_calendar_topic.py`.

## Content ROI in Results: cost per organic click, conversions and decay (D-399, 2026-12-16)

- `src/lib/editorial/roi.ts` (new): per article and per cohort (source, category, month published) AI cost, clicks,
  cost per organic click for 28 and 90 days (only when clicks > 0, else "no clicks yet"), GA4 key events and the
  site analysis's content-decay finding. Read-only, no migration.
- `src/lib/editorial/feedback.ts` (`ResultsView.roi`), `src/components/editorial/workspace/ResultsSection.tsx` (Return
  column, Content ROI section), `src/app/api/admin/editorial/results/export/route.ts` (ROI columns, `kind=cohorts`).
- Docs: `docs/seo/COSTS.md`, user guide, enterprise hardening tracker.
- Tests: `tests/editorial-roi.test.ts`.

## Source credibility scores, and evidence checks that fail closed (D-379, 2026-12-16)

- `seo-agent/app/research_evidence.py` (`credibility`, `credibility_summary`, `product_words`, `credibility_weights`,
  `min_credibility`; `assess` scores every source), `seo-agent/app/flows/content_research.py` (passes the topic's
  words and the owner's rules, keeps the score on each source, logs the distribution).
- `src/lib/editorial/research-briefs.ts` (`attribute`: verified only with a support record; `credibility` kept),
  `research-policy.ts` / `research.ts` (`minCredibility`, `credibilityWeights`), `src/lib/seo-agent/callbacks.ts`
  (`researchRules`), `quality/facts.ts`, `quality/claims.ts` (`low_credibility`), `quality/checks.ts`
  (`criticalBlockers` fails closed, `EVIDENCE_CHECKS`), `research-evidence.ts` and
  `src/components/editorial/ResearchEvidence.tsx` (Source credibility), `ResearchChecksCard.tsx`.
- Tests: `seo-agent/tests/test_research_evidence.py`, `tests/quality-claims.test.ts`, `tests/research-evidence-view.test.tsx`,
  `tests/editorial-research.test.ts`, `tests/editorial-research-drafting.test.ts`.

## Every raw discovery candidate gets one decision, and a run that does not add up fails (D-378, 2026-12-16)

- `seo-agent/app/flows/find_content_topics.py`: candidate keys, the flow's own decisions, `accounting_of` (signed),
  `zero_result_of`, outcome `accounting_error`; `app/metrics.py` two counters; `app/runs.py` decision counts for MCP.
- `src/lib/editorial/discovery.ts` (`saveCandidates` in one transaction with decisions; `/finish` records the flow's
  decisions and checks the count), `discovery-decisions.ts`, `discovery-decisions-policy.ts`, `discovery-ledger.ts`,
  `discovery-funnel.ts`, `DiscoverySection.tsx`, `calendar-address-keys.ts` (`ddec`, `dpage`), `retention.ts`.
- Migration 0111 `seo_discovery_decisions` (rollback `src/db/rollback/0111_discovery_decisions.down.sql`).
- Alert `SeoDiscoveryAccountingError` (`docs/seo/prometheus-alerts.yml`, built into `alerts-for-minikube-repo.yaml`).
- Docs: `docs/seo/EDITORIAL_AUTOMATION.md`, user guide.
- Tests: `seo-agent/tests/test_find_content_topics.py`, `tests/discovery-decisions.test.ts`,
  `tests/migration-0111.test.ts`, `tests/editorial-views.test.ts`, `tests/job-queue.test.ts`.

## Evidence that says the opposite contradicts a claim (D-376, 2026-12-16)

- `src/lib/editorial/quality/polarity.ts` (new), `claims.ts`, `checks.ts`, `service.ts`, `facts.ts`: polarity
  contradictions, high-confidence blocking, `polarity` tally, `claim_polarity_conflict` log line.
- `seo-agent/app/research_evidence.py`, `flows/content_research.py`, `flows/draft_topic.py`: support status
  `contradicted` with the conflict recorded.
- `src/lib/editorial/research-vocabulary.ts`, `research-evidence.ts`, `ResearchEvidence.tsx`, user guide.
- Tests: `tests/quality-claims.test.ts`, `seo-agent/tests/test_claim_polarity.py`, fixture
  `seo-agent/tests/fixtures/claim_polarity.json`.

## Your skills keep every version, preview through the agent, and roll back (D-393, 2026-12-16)

- `src/db/migrations/0115_skill_versions.sql` (rollback `src/db/rollback/0115_skill_versions.down.sql`): immutable
  `seo_agent_skill_versions`, backfilled.
- `src/lib/seo-agent/skills.ts`, `client.ts`; routes `src/app/api/admin/seo/skills/[id]/{versions,rollback,preview}`;
  `src/components/seo/SkillHistory.tsx`, `SkillsManager.tsx`; user guide.
- `seo-agent/app/skill_registry/registry.py` (`preview_admin`), `app/main.py` (`POST /skills/admin/preview`).
- Tests: `tests/skill-versions.test.ts`, `seo-agent/tests/test_agent_admin.py`.

## The whole editorial workflow tested end to end in isolation (D-397 part 2, 2026-12-16)

- `tests/editorial-workflow-e2e.test.ts` (new): one topic from discovery to maintenance, the review's failure
  scenarios, no automatic publication with any failed critical check (28 cases) and controls.
- `src/lib/editorial/quality/facts.ts` (`contentHash` leaves the publication time out; `contentHashes`,
  `isCurrentHash` accept a run stored before), `service.ts` (`currentHashes`), `gate.ts`, `report.ts`,
  `claim-review.ts`, `src/lib/editorial/pipeline.ts`: a scheduled post's checks no longer go stale.
- Docs: decision D-397, enterprise hardening tracker row 22, production readiness report.

## Calendar browser tests run at six widths in CI (D-397, 2026-12-16)

- `e2e/viewports.ts` (new), `playwright.config.ts`: one project per width, 375 to 1920 px.
- `e2e/calendar-responsive.spec.ts` (new), `scripts/e2e-seed.ts`, `scripts/e2e-ci.sh` (new), CI job `e2e` in
  `.github/workflows/ci-moks-cms.yml` (non-blocking), `package.json` scripts `e2e` and `e2e:ci`.
- `src/app/admin/(growth)/calendar/page.tsx`: below 1024 px Priority moves under the title and the date may wrap (the
  list was 34 px wider than its box at 768 px).
- Docs: `docs/seo/OPERATIONS.md`, enterprise hardening tracker, production readiness report.
- Tests: `tests/e2e-browser-coverage.test.ts`; browser results from the CI job.

## Test alert through the real webhook path; editorial rules in the cluster (D-396, 2026-12-16)

- `src/lib/alerts/test-alert.ts`, `src/app/admin/settings/sections/AlertTest.tsx`: Send test alert in Settings →
  Email & notifications, admin only, three per ten minutes, audited, token never logged; posts a synthetic payload
  through `handleWebhookRequest` (`src/lib/alerts/alertmanager.ts`).
- `docs/seo/prometheus-alerts.yml`: worker-delivered rules labelled `delivered_by: web-worker` (Alertmanager discards
  them). `tests/master-ruleset.test.ts` keeps the ruleset's required checks real.

## Stage checkpoints and Resume from failed stage (D-391, 2026-12-16)

- `src/db/migrations/0114_flow_checkpoints.sql` (+ rollback), `src/lib/editorial/checkpoints.ts`,
  `src/lib/editorial/research-briefs.ts`, `src/lib/seo-agent/internal-server.ts`: checkpoint store and reuse callback.
- `src/lib/seo-agent/orchestrate.ts` `resumeCalendarDraft`, `src/app/api/admin/seo/calendar/[id]/resume/route.ts`,
  `src/components/seo/CalendarActions.tsx`, `src/components/editorial/workspace/RecordDetails.tsx`: the Resume action.
- `seo-agent/app/flows/checkpoints.py`, `content_research.py`, `state.py`, `webapp.py`, `metrics.py`, `runs.py`.
- `docs/seo/EXECUTION.md`, user guide.
- Tests: `seo-agent/tests/test_stage_checkpoints.py`, `tests/flow-checkpoints.test.ts`, `tests/callback-idempotency.test.ts`.

## Quantities with units are claims, checked by value (D-377, 2026-12-16)

- `src/lib/editorial/quality/quantities.ts`, `seo-agent/app/quantities.py` (new): quantity reading, exact base values,
  comparison.
- `src/lib/editorial/quality/claims.ts`, `types.ts`, `checks.ts`, `src/components/editorial/ClaimEvidence.tsx`: claim
  kind `quantity`, value match, `quantity_compare` and `quantity_unit` verdicts, kind counts.
- `seo-agent/app/flows/writing.py`, `seo-agent/app/research_evidence.py`: unsupported quantities, `missing_figures`.
- User guide. Tests: `tests/quality-claims.test.ts`, `seo-agent/tests/test_quantities.py`,
  `seo-agent/tests/test_claim_patterns.py`, fixtures `quantities.json` and `claim_patterns.json`.
- Follow-up: each quantity carries what it is a figure of (resource, client or server, request or limit, read or
  write, environment, version, minimum or maximum, period, subject); the same number of something else no longer
  supports a claim (`quantity_context`), another value of the same thing contradicts it.

## A labelled quality regression dataset runs in CI (D-400, 2026-12-16)

- `tests/fixtures/quality-regression/*.json` (new): 115 labelled cases in ten categories.
- `src/lib/editorial/quality/regression.ts` (new): runs a case, compares it with its expected outcome, checks the dataset.
- `tests/quality-regression.test.ts` (new), `scripts/quality-regression.ts` (new, `npm run quality:regression`),
  report `docs/quality/regression/report.md` and `history.json`.

## Final acceptance steps are prepared as runbooks and run only by the owner (D-401, 2026-12-16)

- `docs/engineering/final-acceptance-runbook.md` (new): seven owner-run steps with runbook, needs, pass, abort, record.
- `docs/engineering/72h-validation-plan.md` (new, KAN-178): the plan the owner approves before the window starts.
- `tests/final-acceptance-runbook.test.ts` (new). Jira subtasks KAN-186 and KAN-187 under KAN-181.

## An evidence-based enterprise readiness report decides when epic KAN-158 is done (D-402, 2026-12-16)

- `docs/engineering/enterprise-readiness-report.md` (new): verdict, final acceptance criteria with state and
  evidence, tickets by evidence stage, remaining defects, owner actions, production dependencies.
- `tests/enterprise-readiness-report.test.ts` (new): no Pass without linked evidence, no ready verdict while a final
  acceptance criterion is open, every ticket of the epic listed once.
- `docs/engineering/enterprise-hardening-progress.md`: KAN-181 row and section.

## Lab experiment code is published as a checked, owner-approved bundle on a review branch (D-421, 2026-12-17)

- `src/lib/lab-experiments/publish/` (new): deterministic bundle, path allowlist and secret/account scan, evidence
  links checked in R2, approval of the exact digest, one review branch and pull request per experiment, merge commit
  recorded once. Migration 0131 (`lab_publication`) with rollback; `LAB_PUBLISH=off` pauses submissions.
- KAN-215 follow-up: FFmpeg pinned in the GUI image; Lab Manager posts captures to the CMS media callback.

## The Lab learns from execution history and drafts recipe proposals a person reviews (D-423, 2026-12-17)

- `src/lib/lab-learning/` (new): sanitised run outcomes, deterministic / transient / inconclusive problems with Wilson
  confidence and an insufficient-data state, an exact-match evidence reuse gate, template-written proposals.
- Migration 0132 (`lab_execution_outcome`, `lab_recipe_proposal`) with rollback; Lab settings page sections and
  `/api/admin/lab/learning`. `LAB_LEARNING_SUGGESTIONS` and `LAB_EVIDENCE_REUSE` off by default; nothing is applied.

## One Lab planner for CrewAI, a live Lab page and Lab alerts (D-409, 2026-12-16)

- `seo-agent/app/flows/lab_plan.py` (new): one plan per Lab check, writer feedback from real results, invalidation of
  changed records, countersign of signed evidence. Hooks in `lab_verify.py` and `draft_topic.py`.
- `seo-agent/app/execution/lab_status.py` (new) and `GET /internal/lab/status`; `src/app/admin/settings/sections/lab-status.tsx`
  (new) on Settings → AI & SEO → Lab; alert rules proposed for `k8s-deployments`.

## Lab evidence v3 is signed per run by the Lab Manager and countersigned by the CMS (D-408, 2026-12-16)

- `seo-agent/app/execution/lab_evidence.py` (new) signs; `src/lib/lab/signed-evidence.ts` and `evidence-ingest.ts`
  (new) check and countersign; `verification-summary.ts` shows the `signed` level only for countersigned evidence.
- Migration 0120 (table `lab_signed_evidence`) with rollback; `LAB_EVIDENCE_INGEST=off` stops new writes.

## Lab work runs as approved recipes, with isolated Playwright and Claude Code and capability probes (D-407, 2026-12-16)

- Phase 21 (KAN-194) and Phase 17.1 (KAN-202): recipes in `seo-agent/app/data/lab_recipes/` with typed inputs and a
  closed list of steps; plans that refuse instead of downgrading; fresh workspace, HOME and browser profile per run;
  Claude Code in the Job through the in-cluster LiteLLM only; the retired runner's probes in both Lab images.
- `lab_probes.py`, `lab_recipes.py`, `lab_recipe_runner.py`, `seo-agent/lab/gui/` (GUI image, pinned), workflow
  `lab-gui-image.yml` (build and smoke only); `lab-runner/RETIRED.md` records each component's disposition.

## Lab targets live in the CMS and every Lab Job is pinned to linux-lab with no fallback (D-406, 2026-12-16)

- Migration 0119 (table `lab_target`, rollback in `src/db/rollback/`): linux-lab seeded and the only target that can
  be enabled; admin-only, audit-logged API and Settings → AI & SEO → Lab → Execution targets (probe, enable, disable,
  maintenance); credential references never shown. 0118's `lab_runner` is linked, not changed.
- seo-agent: `execution/lab_placement.py` (selector, toleration, refusal before create), a bounded queue in the Lab
  Manager (`SEO_LAB_QUEUE_WAIT_SECONDS`, `SEO_LAB_DISPATCH_PAUSED`), node and CPU-type failover skipped, lost pods
  ended, discovery and probe endpoints (`/internal/lab/targets`). Alerts `LabWorkerUnavailable`,
  `LabRunsQueueExpired`, `LabPlacementRefused`.
- Tests: `tests/lab-targets.test.ts`, `seo-agent/tests/test_lab_placement.py`.

## The Lab runs as Kubernetes Jobs on linux-lab, a dedicated tainted K3s worker (D-405, 2026-12-16)

- Supersedes D-404 and the runner parts of D-403 after the owner's new plan in Jira (KAN-188). The standalone runner,
  its registration API and its workflow are retired, not deleted; migration 0118 stays as history.
- `docs/engineering/lab-architecture.md` and `lab-transformation-progress.md` updated; the runner routes answer 410
  (`src/lib/lab-runner/http.ts`); the `lab:runner-enroll` option left Admin → API keys.

## The Linux Lab runner registers with the site and sends heartbeats over HTTPS (D-404, 2026-12-16)

- `lab-runner/` (new): the runner program (standard library only) with preflight, register, status, verify, pause,
  resume, unregister and serve. Contract: `docs/engineering/lab-runner-protocol.md` (new).
- Migration 0118 (table `lab_runner`, one registered runner at most) and API routes for register, heartbeat, self and
  unregister. New API key scope `lab:runner-enroll`, admin only.

## One Lab Manager and one outbound Linux runner on the existing linux-lab VPS (D-403, 2026-12-16)

- `docs/engineering/lab-architecture.md` (new): current Lab, findings, `linux-lab` defects and baseline, target,
  migration matrix. `docs/engineering/lab-transformation-progress.md` (new): Phases 16 to 25 (epic KAN-188).
- `tests/lab-transformation-progress.test.ts` (new): known statuses, one row and section per phase, evidence before a
  phase is called Deployed or Production verified.

## Originality score, and copying a research source blocks approval (D-389, 2026-12-16)

- Quality report shows "Originality score" (0–100, a warning below the minimum or with a generic introduction) and
  "Source copying" (blocks approval when a paragraph or a large share of the article is word for word from one
  research source; quotes and code are left out).
- Settings → Quality review → Originality holds the three thresholds. The writer is sent back once when it copies.
- `scripts/originality-baseline.ts` scores the published articles, read only.

## Conflicting research sources are found by code and hold a draft until a person decides (D-380, 2026-12-16)

- `seo-agent/app/research_evidence.py`: `source_conflicts`, status `conflicting_sources`, major-version mismatch,
  `conflicts` and `sourceConflicts` in the assessment.
- `seo-agent/app/flows/content_research.py` (conflicts with origin in the brief), `draft_topic.py` (writer note).
- `src/lib/editorial/research-vocabulary.ts`, `research-briefs.ts`, `research-evidence.ts`,
  `src/components/editorial/ResearchEvidence.tsx`: the status, conflict fields and Calendar view.
- `src/lib/editorial/quality/facts.ts`, `claims.ts`, `types.ts`: `sourceConflictsOf` and the `conflicting_sources`
  verdict. User guide.
- Tests: `seo-agent/tests/test_source_conflicts.py`, `seo-agent/tests/test_claim_polarity.py`,
  `tests/quality-claims.test.ts`, `tests/research-evidence-view.test.tsx`.

## Indexing protection: approval-gated submissions, receipts apart from indexing, an indexing audit with fixes (D-426, 2026-12-17)

- `src/lib/indexing/` (new): eligibility, approval queue with dedupe, quotas and backoff, IndexNow and Bing Webmaster
  adapters (Bing off unless configured), receipts and inspection-only indexing state, the indexing audit report.
- Migration 0135 (`seo_indexing_submission`, `seo_indexing_receipt`, `seo_indexing_status`) with rollback that keeps
  receipts. Hooks in `seo-intel/submission.ts` (routing setting, inspection state, job kind) and `technical.ts`.
- Settings → AI & SEO → IndexNow: Indexing protection sections; `/api/admin/seo/indexing`; alerts
  `SeoIndexingSubmissionsFailing`, `SeoIndexingQuotaExhausted`. Tests: `tests/indexing-protection.test.ts`.
## Every KAN-188 switch, limit and credential in Admin settings (D-435, 2026-12-17)

- New runtime-setting groups and sections for the Lab, distribution, indexing, SEO intelligence pauses, the editorial
  timeline and Alertmanager; secrets in Integrations. `runtimeEnv()` lets an admin-saved value win over the
  deployment's. SLO targets and alert thresholds shown read-only (they stay in Git). Cloud access, provisioning and
  lineage export stay deploy-time. Tests: `tests/kan188-admin-settings.test.ts`.
- D-436 (2026-12-17): Lab settings get a page of their own, AI & automation → AI settings → Lab settings
  (`/admin/settings/ai-seo/lab`), holding Lab switches, limits, publishing and the read-only Lab section.

## Git articles recorded at Published keep the post's publication time (D-437, 2026-12-17)

- `src/lib/editorial/git-import.ts` `recordPublishedGitItem`: `pipeline_at` and the `published` event use the post's
  `published_at`.
- `src/lib/post-files.ts` `pushPostFile`: a live update from a file records the post as a Git article.
- `src/db/migrations/0140_git_recorded_dates.sql` and its rollback: the D-373 items move to their publication time.
- Tests: `tests/editorial-git-parked.test.ts`.

## Lab Jobs run only on worker-4, by name and the GUI label, with no Lab taint (D-440, 2026-12-17)

KAN-188 final acceptance. The Lab VM rejoined the cluster as worker-4, an ordinary worker with `moks.io/gui=true` and no
taint, so the dedicated-worker selector and toleration of D-405 and D-406 matched no node and every Lab run queued.
Lab pods now select `kubernetes.io/hostname=worker-4` and `moks.io/gui=true`, carry no Lab toleration, and the Lab
Manager checks the node object's own name. No fallback to other workers. Migration 0141 refreshes the `linux-lab`
target row's name and selector; the id is kept. See `D-440-lab-jobs-run-on-worker-4.md`.

## Discovery validates what it finds, Invalid topics list, scheduling every 30 minutes (D-443, 2026-12-17)

KAN-239 (child of KAN-188). `find_content_topics_flow` validates the topics it found in the same run through the shared
`app/flows/topic_validation.py`; only valid topics go on to scheduling, the rest wait under Calendar → Invalid topics
(Revalidate, Add anyway, Reject, Delete). Migration 0142 runs `schedule_topic_flow` every 30 minutes, skipped while
nothing waits or editorial automation is paused. See
`D-443-discovery-validates-topics-scheduling-every-30-minutes.md`.

## The Ubuntu desktop on worker-4 is the only Lab; the Lab pods are retired (D-444, 2026-12-18)

KAN-188 final acceptance, owner's decision. seo-agent pauses Lab dispatch (`SEO_LAB_DISPATCH_PAUSED=1`) and turns the
article Lab check and crew research runs off; the tool cache, emulator pool, vCluster slots and the moks-lab isolation
group leave Git (jithendar.com #124, k8s-deployments #204), and the owner deletes the live objects by hand. No code
changes. See `D-444-gui-desktop-is-the-only-lab.md`.

## Evidence from the worker-4 Lab desktop, bound to the exact draft revision (D-452, 2026-12-18)

KAN-252. An admin-only API key scope `lab:evidence-submit` lets the desktop submit one local run for one draft
revision. The CMS checks it (open draft, exact revision, replay, freshness, no credentials, checked and watermarked
captures), stores it countersigned in the D-408 table and shows it on the draft's review page; it counts only for the
revision it names and never on public pages. No migration. See `D-452-desktop-evidence-to-the-exact-draft-revision.md`.
