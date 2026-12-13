# Progress log — jithendar.com

## Flow inventory: delete unused flows (D-190, 2026-12-13, owner plan)

- Inventory of every agent flow (SPECS) against what starts it: schedules seeded by migrations, workflow event
  triggers, web `kickoff` call sites, admin buttons, MCP. Table in `docs/seo/FLOWS.md` (Flow inventory) and D-190.
- **No flow removed**: each has a live starter. `new_article_flow` is kept because Improve, the review queue's
  Regenerate, MCP and the researchFlows=false fallback still start it; D-190 proposes the four steps to retire it.
  No migration (0087 not used).
- Dead code of flows removed earlier: agent `news/desk.py` `style_review` and the stores' `edited_articles`
  (`news_style_review_flow`), the console's `cron`/`news` rerun kinds (`news_dispatch_flow`, per-story news runs), a
  stale docstring in `news/dispatch.py`. Names kept for old run history are untouched (BACKGROUND_FLOWS, runlog words).
- FLOWS.md also corrected: Generate draft runs the research chain when Research first is on, not `new_article_flow`.
- Found, not changed: the news store's `prune` has had no caller since 0054; `draft_story` in `news/desk.py` is only
  reached by tests and the News crew's test replay; the profiles page's style-review button gets a 410.

## Researcher output limit and "all valid topics" (2026-12-13, D-189)

- Research checks → **Researcher output limit (tokens)** (`editorial_research.researcherMaxTokens`, 256–64,000,
  default 8,192 = today's): content_research_agent_flow runs the Editorial Researcher with it (calendar brief
  `researchRules.researcherMaxTokens`). The researcher is told the limit and the brief's existing caps (`BRIEF_LIMITS`)
  and asked for a bounded brief. A truncated answer still fails the research, now with where to raise the limit.
- Topic ranking → Scheduling → **All valid topics** (`editorial_ranking.selection.maxPerRun = "all"`): no per-run cap;
  the flow commits the selection five at a time. Publishing times, per day, per week, minimum gap and the preparation
  lead still decide slots; the rest stay valid. Saved values (live: 1) are not changed.
- Files: `src/lib/editorial/research-policy.ts` (new: the settings schema, client-safe), `research.ts`,
  `ranking-policy.ts`, `topic-flows.ts` (`perRunCap`), `seo-agent/callbacks.ts`, `ResearchChecksCard.tsx`,
  `TopicRankingCard.tsx`; agent `flows/content_research.py`, `flows/schedule_topic.py`, `topic_ranking.py`. Docs:
  `docs/seo/EDITORIAL_AUTOMATION.md`, `FLOWS.md`, user guide settings rows. No migration.
- Tests: `tests/editorial-research.test.ts`, `editorial-research-drafting.test.ts`, `editorial-topic-flows.test.ts`;
  agent `test_research_drafting.py`, `test_schedule_topic.py`, `test_topic_ranking.py`.


## Sources without a publisher; calendar status follows the pipeline state (D-188, 2026-12-13)

- **Why.** Live read-only checks: five drafts in `validation_failed` on `sources.N.publisher: Too small` (a source with
  no publisher, not a fact error), and rows whose `status` contradicted `pipeline_state` (drafting on
  generation_failed / research_failed, in_review on validation_failed).
- **What changed.** `lib/content/schema.ts` (publisher optional, "" read as absent), `db/schema.ts` `Source`,
  `lib/posts.ts`, `lib/pages/article.tsx`, `app/admin/posts/PostEditor.tsx`. New `lib/editorial/calendar-status.ts`
  (`STATUS_RULES`, `syncCalendarStatus`), applied in `pipeline.ts` `moveTo()` and `seo-intel/calendar.ts`
  `reconcileCalendar()`. Migration `0085_calendar_status_sync.sql` + rollback.
- **Tests.** `tests/editorial-status-sync.test.ts` (new: rules, moveTo, reconcile, migration 0085 apply/rollback/apply
  over every state × status), `tests/editorial-research-drafting.test.ts` (empty publishers validate; a fact-check
  error still fails).
- **Manual steps.** None. The items already in `validation_failed` for the publisher are re-checked once their post is
  saved, or a person retries them.

## Content calendar over the admin MCP server (2026-12-11, owner request)

The owner's assistant could not sign in to /admin (Cloudflare human check, working as intended) and the admin MCP
server had no calendar tools. Three tools now cover it.

- `seo-agent/app/mcp/calendar_tools.py`: `list_calendar` (seo:read), `add_calendar_topic` and `update_calendar_topic`
  (seo:flows; no new scope, so a connected client needs no new consent). Free text comes back as untrusted_content.
- `src/lib/seo-agent/callbacks-calendar.ts` + three routes in `internal-server.ts` (`GET/POST /mcp-calendar`,
  `POST /mcp-calendar/{id}`): thin wrappers over the admin calendar's own functions; audit actions
  `seo.calendar.create` / `seo.calendar.update` with the MCP client as the actor.
- **A date cannot be set over MCP, on purpose**: a date starts a draft (paid LLM work) and leads to a scheduled post.
  A topic lands under Unscheduled. Also not possible: delete, link a post, change owner, draft, schedule, publish.
- Duplicates are refused: a title that matches a live calendar item or an existing post (case and punctuation
  ignored), and a title that was added over MCP before and then removed.
- The per-tool switch (Settings → AI & SEO → MCP → admin tools switched off) covers the new tools like the others.
- Docs: `docs/seo/MCP.md` tool table; user guide "MCP: servers and connected assistants".
- Tests: `tests/mcp-calendar-callbacks.test.ts` (new, 6), `seo-agent/tests/test_mcp.py` (2 new, read-only list
  updated), `seo-agent/tests/test_contract.py` (3 calls). **Nothing was run** in the session (no node_modules, and
  the agent's test packages are not installed here); `ruff check` passes on the agent files.
- Fix (2026-12-13, master red after #361/#362): `handleCallback` answered 405 at the first path match, so
  `POST /mcp-calendar` hit the `GET` route; it now tries every route for the path and answers 405 only when no method
  matches. `ConnectedAccounts.tsx` sign-in-again links use `<Link>` (lint).
- Not done: setting dates over MCP behind an explicit flag and a daily limit; a "suggested by an assistant" inbox;
  keyword evidence and a cannibalization warning on each item.

## Flat admin navigation pilot (2026-12-07)

- Main sidebar groups now expand inline to direct page links, with a mobile drawer. Existing route visibility,
  badges, search and pinned pages carry forward.
- Editorial calendar and Topics use URL filters. CrewAI configuration uses stacked sections. Former configuration
  tab URLs redirect to their corresponding sections, including repository group links.
- This pilot covers the calendar and CrewAI navigation. Other module-specific controls and the existing settings
  workspaces are follow-up surfaces.

## Topic discovery refresh after seed changes (2026-12-07)

- Saving a changed DataForSEO seed list queues one refresh on the next eligible discovery run. Reordering seeds,
  changing case or adding duplicates does not queue a refresh. The refresh still requires a configured interval,
  credentials, available budget, and elapsed retry backoff. An older run cannot consume a newer pending edit.
- Discovery run details now include reasons and next due times for skipped sources when available. Topic
  Discovery settings, the user guide and the CrewAI diagram describe the timing.
- Verification: all 43 focused web tests and 20 runner tests passed. Type checking and lint passed, with six lint
  warnings in unchanged lines. The full web suite was interrupted after the concurrent verification attempts
  exceeded available resources. The isolated production build compiled successfully and was killed during its
  TypeScript phase with exit 137. No deployment or live source run was performed.

## Calendar publication through publish_flow and the editorial lifecycle (D-181, 2026-12-06)

- **Why.** Owner brief "Phase 8". Owner answers: "Require a person's approval to publish" on at release (switchable);
  every calendar item needs validation or a person's override with a reason.
- **What changed.**
  - Web: `src/lib/editorial/eligibility.ts` (seven requirements, `canApprove`, Phase 7's `qualityGate`/`visualAuditGate`),
    `publication.ts` (approve, reject, mark validated, cancel, retry, verify again; one approval for both reviews with
    `approveQuality` and `approvalFromQualityReview`; `calendarPublishGate` for people's
    saves; `publishDue`, claim, publish, fail, verify, sweep; the panel's view), `publication-callbacks.ts`,
    `lifecycle.ts` (five fields, transitions, derivation, sync, history), `posts.ts` (the gate in `updatePost`,
    `publishScheduledPost`, calendar posts routed to `publishDue`), `publishing.ts` (old automatic gate removed),
    `pipeline.ts` (scheduling checks eligibility, tick syncs and sweeps), `policy.ts`/`settings.ts` (`requireApproval`),
    `overview.ts`, `metrics.ts`, `seo-agent/client.ts` (`startPublication`), internal-server routes, the admin route
    `api/admin/editorial/items/[id]/publication`, `PublicationPanel` in Pipeline, the setting in Publishing &
    scheduling, user guide and settings rows.
  - seo-agent: `app/flows/publish.py` (calendar mode: claim, publish, verify), `app/flows/__init__.py`
    (`check_kickoff`, `_publish_admits`), `app/runs.py` (`FlowSpec.admits`, trigger words), `app/state.py`
    (`PublishInput` modes, trigger `publication`), `app/services/publication.py`, `app/main.py` (start endpoint),
    `app/webapp.py` (three callbacks).
  - Migration `0078_publication_lifecycle.sql` (+ rollback): `editorial_content_hash`, the five state columns,
    approval, rejection, override, cancellation and URL columns, `seo_lifecycle_events`, `seo_publications`, the
    trigger CHECK, backfill.
  - Tests: `tests/editorial-publication.test.ts` (30), fixtures in editorial-automation, seo-intel-cms and
    post-duplicates now validate and approve; seo-agent `test_flows.py` (calendar mode, trigger binding),
    `test_contract.py`.
  - Docs: EDITORIAL_AUTOMATION "Publication and lifecycle", FLOWS publish_flow calendar mode, DECISIONS D-181, AGENTS
    rule 10.
- **Commands run.** See the PR body for the final numbers.
- **Open issues.** Items that did not come through
  validate_calendar_topic_flow (news topics, items a person added, calendar items from before D-178) need "Mark topic
  validated" with a reason before they can be scheduled or published.

## Performance intelligence: SEO strategy and content performance audits (D-182, 2026-12-06)

- **Why.** The owner's Phase 9 brief: `seo_strategist_flow` and `content_performance_audit_flow` on the Phase 3 agents
  and the existing SEO integrations, recommendation-only, with actual metrics kept apart from estimates and missing data.
- **What changed.**
  - seo-agent `app/agents/performance.py`: task variants of the SEO Strategist (`SEO_STRATEGY`, cms-primary) and the
    Content Performance Analyst (`CLASSIFY` cms-fast, `DEEP_AUDIT` cms-primary), their schemas, and the deterministic
    checks (labels against numbers, numbers against the input, dates matched whole, strategy items need cited facts
    and a published target). `agents/runner.py`: `run_agent` accepts an `AgentSpec` (a catalogue agent only).
  - seo-agent `app/flows/seo_strategy.py`, `app/flows/performance_audit.py` (inputs `window_days` 7/30/60/90 and
    `deep_max`); registered in SPECS, FLOW_INFO and CRON_FLOWS; `webapp.py` client methods.
  - Web `src/lib/seo-intel/performance/`: `metrics.ts` (per-article window data with basis), `freshness.ts`,
    `strategy.ts` (numbered facts), `callbacks.ts` (data and store callbacks), `reports.ts` (read side for Phase 10);
    four internal routes `POST /performance/{audit,strategy}[/data]`.
  - Recommendations: `origin`, `report_id` and evidence `basis` stored and listed; pending crew recommendations kept
    out of automatic drafting in `drafts.ts`, `seo-agent/callbacks.ts weeklyCandidates` and `optimize.ts` until
    approved; the Recommendations page names the proposing agent and shows each evidence number's basis.
  - Migration `0079_performance_intelligence.sql` (+ rollback): `seo_performance_reports`, `seo_performance_articles`,
    `seo_recommendations.origin` / `report_id`, `seo_recommendation_evidence.basis`.
  - CrewAI catalogue (`src/lib/crewai/flows.ts`): both flows under Insights, schedulable.
  - Docs: `docs/seo/PERFORMANCE_INTELLIGENCE.md`, `docs/seo/DECISIONS.md` D-182, `docs/seo/FLOWS.md`,
    `docs/seo/CREWS.md`, `seo-agent/README.md`, the user guide.
- **Tests.** `seo-agent/tests/test_performance_intelligence.py` (27), `tests/seo-performance-intelligence.test.ts` (15).
- **Manual steps.** Optional: schedule `content_performance_audit_flow` daily in CrewAI console → Schedules with inputs
  such as `{"window_days": 30}` (one schedule per window you want), and `seo_strategist_flow` when wanted. Neither has a
  built-in schedule. Leave `SEO_CREW_MODELS` without an entry for `performance_intelligence.performance_analyst` to keep
  fast classification and primary analysis apart.

## Research, drafting and images: three flows (D-179, 2026-12-06)

- **Why.** Owner brief "Phase 6: research, article drafting and image generation". Owner answers: a switch with
  rollback (off by default; `new_article_flow` stays for Improve and rollback until Phase 10); research at drafting
  time.
- **What changed.**
  - seo-agent: `app/flows/content_research.py` (load → gather → Editorial Researcher → store),
    `app/flows/draft_topic.py` (load → Content Writer → check → web validation → save; one retry),
    `app/flows/draft_images.py` (plan → follow → finish), `app/flows/lab_verify.py` (new_article_flow's lab step,
    shared), `app/flows/schedule_topic.py` (logs drafting), `app/agents/schemas.py` (research sources with publisher,
    date, reliability and kind; findings, conflicts, outline, internal links; the writer's SEO fields and source
    references), `app/agents/catalogue.py` (post-processing keeps only sources and paths the agent had;
    `agents-v2` prompts), `app/state.py`, `app/webapp.py` (six callbacks), `app/workflows/catalogue.py` (two event
    triggers), `app/flows/__init__.py`, `app/metrics.py`, `app/runs.py`.
  - Web: `src/lib/editorial/research-briefs.ts` (save, attribute, minimum, latest, search over stored data),
    `src/lib/editorial/draft-images.ts` (plan, request, settle, retry, metadata, alt checks),
    `src/lib/editorial/research.ts` (`researchFlows` switch), `src/lib/editorial/topic-flows.ts` (drafting after
    scheduling), `src/lib/seo-agent/orchestrate.ts` (`draftingFlow`),
    `src/lib/seo-intel/handoff.ts` (a research draft's fields; no cover job), `src/lib/editorial/pipeline.ts`
    (`checkDraftImages`, pause-aware), `src/lib/seo-agent/callbacks.ts` (`researchId`), internal-server routes, admin
    routes (`calendar/{id}/research`, `calendar/{id}/images`, Retry images on both paths), the Research checks card,
    the flow catalogue.
  - Migration `0076_editorial_research_drafting.sql` (+ rollback): `seo_editorial_research`, `seo_draft_images`,
    `seo_drafts.research_id`.
  - Docs: DECISIONS D-179, `docs/seo/FLOWS.md`, `docs/seo/EDITORIAL_AUTOMATION.md`, settings and user guide rows.
- **Tests.** `seo-agent/tests/test_research_drafting.py` and `tests/editorial-research-drafting.test.ts`; each file's
  header lists what is mocked (model calls, the web app or the agent over HTTP, LiteLLM, image jobs' completion) and
  what runs for real (CrewAI structured output, Postgres with the migrations, the flow runner and workflow triggers).
- **Owner's note (content.txt) checked.** Drafting starts when schedule_topic finishes (with Research first on);
  the item is `drafting`; draft_topic_flow runs the lab check, and a failed command keeps the item at
  `validation_failed` (never scheduled) until fixed; images add the featured image and technical diagrams.
- **Open issues.** Technical diagrams are the site's infographics (editable spec), not draw.io: there is no draw.io
  generator or renderer yet. `new_article_flow` still serves Improve and regenerate, and stays the rollback path,
  until Phase 10. The research brief has no admin page of its own yet (JSON routes only).

## Editorial admin: workflows board, agents, registry skills in the admin (D-183, 2026-12-06)

- **Why.** The owner's Phase 10 brief, the part that needs only Phases 2–4. Calendar lifecycle columns, the Quality page
  and SEO & performance follow once Phases 5–9 merge.
- **What changed.**
  - Migration `0080_agent_executions.sql` (+ rollback): `seo_agent_executions`, one row per agent execution.
  - seo-agent `agents/executions.py` (new; `run_agent` records every execution, never failing it), `agents/describe.py`
    (new; `GET /agents`), `skill_registry/{store,registry}.py` (`crew_skill_assignments`: admin changes win over
    `skill_assignments.yaml`, reset, preview, `FORCED` for test runs), `flows/skill_test.py` (new `skill_test_flow`,
    admin-only), `main.py` (assign/unassign/preview/reset routes, `GET /agents`), `scripts/db-role.sql` (INSERT on the
    new table).
  - Web: `/admin/crewai/workflows` (`lib/editorial/workflows.ts`, `WorkflowActions`), `/admin/crewai/agents` and
    `/admin/crewai/agents/[ref]` (`lib/editorial/agents.ts`), the Skills page's versioned skills and
    `/admin/automation/skills/registry/[name]` (`SkillRegistryControls`), `POST/GET /api/admin/crewai/skills/{name}`,
    the run page's skill test result; Retry on failed, timed-out and cancelled runs (`/api/admin/crewai/runs/{id}`);
    console tabs Workflows and Agents; menu entries; user guide entries.
  - Tests: `tests/editorial-admin.test.ts`; the 401/403 sweep now covers `/api/admin/editorial` and `/api/admin/crewai`;
    seo-agent `tests/test_agent_admin.py` (with PostgreSQL: migration 0080 and its rollback, the assignment store).
  - Docs: `docs/seo/SKILLS.md` (assignments changed in the admin, preview and test runs), D-183.
- **Manual steps.** None: migration 0080 runs at the web app's start; the agent's new table appears at its next start;
  the self-managed role needs `scripts/db-role.sql` re-applied for the INSERT grant (otherwise executions are not
  recorded and the agent logs `agent_execution_not_recorded`).

## Article quality validation and human review (D-180, 2026-12-06)

- **Why.** The owner's Phase 7 brief: one shared validation service (content, SEO, images, workflow), a
  `visual_auditor_flow` that inspects the actual image files, the Editorial Quality Reviewer, mandatory failed or
  unverified checks blocking approval, human approval mandatory, manual correction and re-audit. No publishing.
- **What changed.**
  - Migration 0077 (rollback in `src/db/rollback/`): `seo_quality_runs` (one per post version: content hash, trigger,
    pending agent sources, readiness, approval), `seo_quality_checks` (status, explanation, evidence, check version,
    time), `seo_visual_audits` (one row per image). New pipeline state `ready_for_review` (text column, no constraint).
  - `src/lib/editorial/quality/`: `checks.ts` (catalogue of 40 checks, 27 mandatory; the rules, the agent results → statuses,
    readiness), `facts.ts`, `store.ts`, `service.ts` (start a run, kick off the two flows, unverified when a source
    cannot start or ends without reporting), `callbacks.ts` (images, one image's file as JPEG, article, results),
    `gate.ts` (`qualityGate`, `visualAuditGate`), `approve.ts` (Approve, Check again), `report.ts`, `settings.ts`.
  - `pipeline.ts`: with the gate on, `images_generated` → check run → `ready_for_review` / `validation_failed`; an edit
    re-checks; the worker tick polls running check runs. Off (default): unchanged.
  - Admin: Editorial calendar → Pipeline → an item (`/admin/calendar/pipeline/{id}`: checks by category with evidence,
    visual audit per image, Approve with a note, Check again); Settings → Editorial calendar → Quality review (gate
    switch, minimum image size, maximum file size, duplicate similarity: all empty). API
    `/api/admin/editorial/quality/{id}` (GET report, POST approve/rerun) and `/api/admin/editorial/quality/settings`.
  - seo-agent: `app/flows/quality.py` (`visual_auditor_flow`, `editorial_quality_flow` on the D-175 agents with the
    `task:visual-audit` / `task:quality-review` skills), webapp callbacks, SPECS/FLOW_INFO/metrics.
  - Tests: `tests/article-quality.test.ts` (rules, unsupported claims, missing evidence, image metadata, visual audit
    failures, unverified results, approval blocking, pipeline end to end), `seo-agent/tests/test_quality_flows.py`.
  - Docs: `docs/seo/EDITORIAL_AUTOMATION.md`, `docs/seo/CREWS.md`, D-180.
- **Manual steps.** None to deploy. To use it: Settings → Editorial calendar → Quality review → switch the gate on
  (and set any limits you want checked). The Visual Auditor needs a vision-capable model behind `cms-vision` (by
  default `LITELLM_MODEL`); without one every visual check is unverified and items stop at Validation failed.

## Fix live `find_content_topics_flow` churn, rate limits, ideas re-import, empty news ingest, and DataForSEO skip notes (D-178 fix, 2026-12-06)

- **Why.** Live production runs of `find_content_topics_flow` (after D-178 / #340 & #342) asked all 5 sources every minute because `DEFAULT_DISCOVERY_SETTINGS.intervals` defaulted to `null` (leaving `next_due_at = NULL`), re-imported already-ingested `seo_content_ideas` rows every run (`updated: 1`), spent ~3s in empty `news` `dedupe` + created empty `news_runs` rows when 0 `news_sources` were due, and omitted `dataforseo`'s skip reason from flow run logs and `outputs.result.notes`.
- **What changed.**
  - `src/lib/editorial/discovery-policy.ts`: changed `DEFAULT_DISCOVERY_SETTINGS.intervals` to `{ x: 360, dataforseo: null, news: 60, gsc: 1440, ideas: 60 }`.
  - `src/lib/editorial/discovery.ts`: exported `merge()` with undefined-stripping so legacy saved `editorial_discovery` rows omitting `intervals` inherit the non-null defaults; updated `sourceDue(state, now, intervalMinutes)` to treat explicit `null` intervals as not due on scheduled runs (still runnable via manual Run now / `force: true`) and to enforce `max(intervalMinutes, backoffMinutes(failures))` from `last_attempt_at` on existing `next_due_at IS NULL` rows; filtered already-imported ideas (`NOT EXISTS` in `seo_topic_source_items` where `source = 'content_idea'`) in `discoverySeoSignals()` with a clear `notes.ideas` message when all waiting ideas are already imported; stopped empty `news` runs in `discoveryFinish()` from advancing `seo_discovery_sources.last_success_at`.
  - `src/app/admin/settings/sections/topic-discovery.tsx` & `src/components/editorial/TopicDiscoveryCard.tsx`: passed `settings.intervals[k]` into `sourceDue()` and updated Rate limits copy/hints.
  - `seo-agent/app/news/store.py`, `seo-agent/app/news/desk.py`, `seo-agent/app/flows/find_content_topics.py`: added `has_pending_dedupe()` and `recent_clusters(..., include_updated=True)` on `NewsStore`/`PgNewsStore`/`MemoryNewsStore`, `due_sources()` and `has_pending_ingest_work()` in `desk.py`, short-circuited `dedupe` & `classify` on 0 new items with no unclustered/stale-embedding backlog (and skipped building `Deduper`/cluster state inside `dedupe_and_cluster` when `fresh` is empty), skipped opening `news_runs` in `find_content_topics.news()` when no enabled `news_sources` are due and no backlog waits while still reading unconsumed/touched clusters, and called `self._note("dataforseo", why)` alongside `self._skip("dataforseo", why)` in `find_content_topics.dataforseo()`.
  - User guide & docs: `src/lib/user-guide.ts`, `src/lib/user-guide-settings.ts`, `docs/seo/EDITORIAL_AUTOMATION.md`, `docs/seo/DECISIONS.md` (D-178 fix note).
  - Tests: `tests/editorial-discovery.test.ts`, `seo-agent/tests/test_find_content_topics.py`, `seo-agent/tests/test_news_flows.py`, `seo-agent/tests/test_news_postgres.py`.
- **Commands run.**
  - `npm run lint` (`eslint .` on clean tree excluding untracked `services/`): pass (0 errors, 6 pre-existing warnings in `src/lib/reports/`).
  - `npm run typecheck`: pass (`next typegen && tsc --noEmit`, 0 errors).
  - `npm test`: 194 passed + 4 loopback-server files (`backup-s3`, `observability`, `seo-agent-endpoint`, `seo-v4-agent`, 52 tests) passed outside sandbox = 198/198 tracked test files passed (2,308 passed, 1 skipped); 1 pre-existing untracked file (`tests/session-hint.test.ts`) failed.
  - `npm run build` (on clean tree excluding untracked `services/`): pass (compiled in 20.5s, TypeScript 20.0s).
  - `seo-agent`: `ruff check app tests` pass, `mypy app` pass (151 files), `pytest -q -rs` pass (1,130 passed, 23 skipped for Postgres/Docker/model-dir).
- **Open issues.** (Resolved by D-185: hourly since migration 0082.) Every-minute `find-content-topics` cron (`* * * * *`) still launched a K8s pod every minute even when `nothing_due` (per D-178); pre-flight skipping in `/schedules/dispatch` would also need to account for `pendingValidation > 0` recovery for `validate_calendar_topic_flow` (flagged for owner decision).
- **Manual steps.** None required for legacy settings or `next_due_at IS NULL` rows; if `editorial_discovery` was already saved with explicit all-`null` intervals after #340, set desired intervals in Editorial calendar → Settings → Topic discovery → Rate limits (or delete the `intervals` key to use defaults).

## Topic discovery, validation and scheduling: three flows (D-178, 2026-12-06)

- **Why.** Owner brief "Phase 5" and the owner's note (find → validate → schedule, delete unused flows). Owner answers:
  discovery literally every minute; replace and delete the old three flows; DataForSEO by seed list (off when empty);
  open after Phases 2–4.
- **What changed.**
  - seo-agent: `app/flows/find_content_topics.py` (was editorial_discovery.py: per-source due check, failure isolation,
    DataForSEO step, normalisation), `app/flows/validate_calendar_topic.py` (claim → context → Editorial Strategist →
    decide → store), `app/flows/schedule_topic.py` (load → rank → commit), `app/topic_ranking.py` (pure ranking),
    `app/workflows/catalogue.py` (the three definitions and the two event triggers), `app/webapp.py` (new callbacks),
    `app/runs.py` (outputs `calendar_ids`, `topic_ids`), `app/metrics.py` (flows, `seo_editorial_discovery_source_total`).
    Deleted: `editorial_selection.py`, `topic_validation.py`, `topic_planning.py`, `crews/planning.py`,
    `crews/topic_validation.py`.
  - Web: `src/lib/editorial/topic-flows.ts` (validation claim/result, schedule candidates/commit, vouch),
    `discovery.ts` (plan with source state, idempotent candidates, finish with source outcomes, DataForSEO callback),
    `discovery-policy.ts` (seeds, intervals), `ranking-policy.ts`/`ranking.ts` (fixed weights; settings trimmed),
    `validation.ts` (gate helpers only), `feedback.ts` (six factors), `pipeline.ts` (`calendarTaken` slots),
    `seo-intel/dataforseo.ts` (keyword ideas, spend counted), `seo-intel/calendar.ts` (insert in a transaction),
    `metrics.ts` (`moks_editorial_topics_open`), internal-server routes, admin routes (`validation/run`, topic actions
    validate/schedule; `ranking/score` deleted), Topics view tabs, Topic discovery / ranking / validation settings,
    automation overview, flow catalogue, skills (two crews out), user guide and settings rows.
  - Migration `0075_editorial_topic_flows.sql` (+ rollback): statuses, validation and claim columns,
    `seo_topic_source_items`, `seo_discovery_sources`, the `find-content-topics` schedule (`* * * * *`), old schedules,
    catalogue rows, crews and two built-in skills removed.
  - Docs: `docs/seo/EDITORIAL_AUTOMATION.md` (Topic flows), `docs/seo/FLOWS.md`, DECISIONS D-178.
- **Commands run.** See the PR body for the final numbers.
- **Open issues.** news_job_flow still posts news topics to the calendar without validation (Phase 1 D-9). Scheduled
  entries are drafted only at the preparation lead (editorialTick) or by a person until Phase 6's drafting flow. The
  every-minute schedule starts one pod a minute while discovery is on.
- **Manual steps.** After deploy: set Topic discovery → Rate limits (DataForSEO only runs with seeds and an interval);
  check the `find-content-topics` schedule in AI & automation → Schedules (enabled by the migration); the old topics
  are validated again by the new flow (LLM cost per topic). Reindex not needed.

## Pause also holds back the handoff cover (D-184 fix, 2026-12-06)

- **Why.** Found after #339: a draft handed off while paused with "also stop writing and images" still requested its
  cover, and a cover a person added did not move a drafted item on until Resume.
- **What changed.** `lib/seo-intel/handoff.ts` holds the cover back while halted; `lib/editorial/pipeline.ts`
  `checkImages(…, { start: false })` while halted (no job, places finished images, moves an item with its cover on);
  `policy.ts` `IMAGES_HELD_NOTE`. Docs: `EDITORIAL_AUTOMATION.md`, D-184.
- **Manual steps.** None.

## Phase 2 follow-ups: step idempotency, flow lists from SPECS, pause stops writing and images (D-184, 2026-12-06)

- **Why.** The rest of the Phase 1 assessment's Phase 2 list after D-176.
- **What changed.**
  - Migration `0081_callback_idempotency.sql` (+ rollback): `seo_callback_requests`.
  - `lib/seo-agent/idempotency.ts` (new) and `internal-server.ts`: a callback with an Idempotency-Key is done once per
    route and key; `seo-intel/jobs.ts` retention removes old keys.
  - seo-agent `webapp.py` (`IDEMPOTENCY_KEY`), `flows/base.py` (`SeoFlow.once`, `once_key`); report, backup, news and
    publish flows send keys for their notifications and the search-engine submission.
  - seo-agent `flows/__init__.py`: every flow gets its own metric label; `test_console.py` checks the TS flow lists.
  - `lib/backup/catalog.ts`: `seo_callback_requests` excluded from backups.
  - Editorial: `policy.ts` `pauseStopsWork` + `workHalted`; `pipeline.ts` (no automatic draft, no image job while
    halted; held-back items written after Resume); `orchestrate.ts` `draftOrDefer`; news and ideas callbacks use it;
    Settings → Publishing and scheduling checkbox; calendar banner.
  - Docs: `docs/seo/EXECUTION.md` "Step idempotency", `docs/seo/EDITORIAL_AUTOMATION.md` "Emergency pause", D-184.
- **Manual steps.** None. The pause option starts off.


## Skill registry: versioned SKILL.md packages for the CrewAI agents (D-177, 2026-12-06)

- **Why.** The owner's Phase 4 brief (centralized CrewAI skill registry). The owner chose a file registry beside the
  admin's skills (D-96) over extending `seo_agent_skills`.
- **What changed.**
  - `seo-agent/app/skill_registry/`: discovery and validation (CrewAI's SKILL.md parser), the lock file, the
    assignments, the store (`crew_skill_states`, `crew_skill_versions`, `crew_skill_audit`, `crew_skill_executions`, the
    agent's own tables), the per-run plan, the execution record, CLI `python -m app.skill_registry validate|list|lock`.
  - `seo-agent/app/data/skills/`: ten skills (content-research, seo-content-optimization, editorial-writing,
    fact-checking, image-seo, technical-diagram-review, content-quality-review, seo-performance-analysis,
    content-performance-analysis, internal-linking), `skills.lock.json`, `skill_assignments.yaml` (the seven #334 agents).
  - `crews/common.py`: `run_crew` gets skills through `skills_for_run` and records them after the run;
    `crews/skills.py`: `AgentSkill.source` and `sha256`; `agents/runner.py`: the Visual Auditor's vision call gets and
    records its skills the same way (test `test_skills_reach_the_agent_by_its_crew_key_only` now names its admin skills
    apart from the registry's).
  - `main.py`: tables and registration at start-up; `GET /skills/registry`, `POST /skills/registry/{name}/activate|deactivate`,
    `GET /skills/registry/{audit,versions,executions}`. Metric `seo_crew_skill_executions_total`.
  - Docs: `docs/seo/SKILLS.md`, `docs/seo/CREWS.md`, `docs/seo/DECISIONS.md` D-177, `seo-agent/README.md`.
- **Manual steps.** None. The tables appear at the agent's next start. No agent gets a registry skill until a flow runs
  the D-175 agents.

## Workflow engine: definitions, retries, time-outs, event triggers (D-176, 2026-12-06)

- **Why.** Owner brief "Phase 2: workflow orchestration and execution engine"; Phase 1 assessment: extend the D-114
  engine, do not build a second one.
- **What changed.**
  - seo-agent `app/workflows/` (new): `definition.py`, `registry.py` (checks + GET /workflows), `retry.py`,
    `events.py`, `catalogue.py` (credentials-free job, queue and backup flows).
  - seo-agent `app/runs.py`: statuses `retrying`/`timed_out`, attempts, per-workflow time limit and slots, event
    firing in the same UPDATE as the end, `retry()` (POST /flows/runs/{id}/retry), correlation id inherited.
  - seo-agent `app/execution/`: requeues due retries, one Job per attempt (`-retry<k>`), per-workflow pod limit,
    deadline → `timed_out`, run metadata labels/annotations, resources and credentials per workflow.
  - seo-agent: schedules pass `schedule:<id>:<slot>` as idempotency key; step `seq` continues across attempts; log
    lines carry `correlation_id`; Agent limits gain Automatic retries, First retry after, Longest wait between retries;
    metrics `seo_flow_retries_total`, `seo_workflow_events_total`.
  - Migration `0074_workflow_engine.sql` (+ rollback).
  - Web: new statuses everywhere a run status is shown or counted; run page shows attempt N of M, the next attempt,
    the trigger run, earlier attempts and **Retry now**; cancel works on a retrying run.
  - Docs: `docs/seo/EXECUTION.md` "Workflows", `docs/seo/DECISIONS.md` D-176, alert rule.
- **Manual steps.** None for current behaviour (nothing is retried until a workflow is declared retryable and Agent
  limits → Automatic retries is set). monitoring: the flow-runs panels may add `timed_out`, retries and events.

## Specialized agents in three logical crews (D-175, 2026-12-06)

- **Why.** Phase 3 of the editorial CrewAI plan: reusable agents for the workflows to come.
- **What changed.**
  - seo-agent `app/agents/`: `catalogue.py` (seven agents in the Editorial Intelligence, Visual Quality and Performance
    Intelligence crews), `schemas.py` (structured input and output), `aliases.py` (`cms-primary`, `cms-fast`,
    `cms-vision`), `runner.py` (`run_agent`: one agent per execution, timeouts, retries, error codes, execution metadata).
  - seo-agent `app/langfuse.py` + `app/tracing.py`: optional Langfuse export of agent executions (OTLP, metadata only).
  - seo-agent `app/config.py`: `CMS_MODEL_PRIMARY/FAST/VISION`, `CMS_AGENT_TIMEOUTS`, `CMS_AGENT_RETRIES`,
    `LANGFUSE_HOST/PUBLIC_KEY/SECRET_KEY`. `app/metrics.py`: `seo_agent_runs_total`, `seo_agent_duration_seconds`.
  - Tests: `test_agents.py`, `test_agents_runner.py`, `test_langfuse.py`.
  - Docs: `docs/seo/CREWS.md` (Specialized agents), `docs/LLM_GATEWAY.md` (aliases), `seo-agent/README.md`, D-175.
- **Manual steps.** None. The tiers use the service's current aliases (nothing to add in LiteLLM). For Langfuse,
  later: deploy it and set the three `LANGFUSE_*` values in `seo-agent-env`.

## Topic discovery explains empty sources (D-174, 2026-12-05)

- **Why.** Review of topic discovery (owner, 2026-12-05): X had been idle since 12-04 with no reason shown, Search
  Console gaps were 0 in every run (and a failure would also have been 0), and every run row said manual / seo-agent.
- **What changed.**
  - `lib/editorial/discovery.ts`: the plan adds `x.useSpikeTopics`, `x.spikeTopics`, `news.sources`; seo-signals adds
    `notes` and `errors` (no more swallowed gap errors); `/finish` stores `notes` and takes trigger and actor from
    `seo_flow_runs`.
  - `lib/seo-intel/keywords.ts`: `contentGapsEmptyReason` (no data, no clusters, or the closest cluster's numbers).
  - seo-agent `flows/editorial_discovery.py`: a note per source that found nothing (run log + `/finish`); gap errors
    make the run `partial`.
  - `lib/editorial/overview.ts`, Topics page, Settings → Topic discovery: runs show their notes and "(scheduled)".
  - Docs: `docs/seo/EDITORIAL_AUTOMATION.md`, `docs/seo/DECISIONS.md` D-174.
- **Manual steps.** None. Runs before this change have no notes.

## DataForSEO run reasons, actor, cost and one backlink snapshot a day (D-173, 2026-12-05)

- **Why.** Review of the first DataForSEO flow runs (Keyword volume and difficulty #1, Live Google ranks #1, Backlinks
  #1): two wrote 0 rows without saying why, Data sync named `seo-agent`, cost was hidden, and a second backlinks run
  stored a duplicate snapshot.
- **What changed.**
  - `seo-intel/dataforseo.ts`: keywords with nothing stale → `succeeded` + `up_to_date` note; Live Google ranks without
    tracked keywords → `skipped` + `no_tracked_keywords`; backlinks replaces the same UTC day's earlier snapshot.
  - `seo-agent/callbacks-v4.ts` (`runJob`): a manual job's actor is the flow run's actor; the answer carries `costUsd`.
  - `seo-agent/app/flows/jobs.py`: the log line says what paid API calls cost; a success with a note ends with the
    note's code as outcome (`up_to_date`, `no_data`).
  - `crewai/runs.ts`, CrewAI runs list and run page: the job's note under the run, "API $0.05" for a job's cost.
  - Data sync (`sync/page.tsx`, `SyncErrorCell.tsx`, `queries.ts`): notes in grey, cost under the request count.
  - Docs: `docs/seo/DATAFORSEO.md`, `docs/seo/DECISIONS.md` D-173; user guide (Data sync, Backlinks).
- **Manual steps.** None. The two identical snapshots of 2026-12-05 (03:26Z and 04:42Z) stay; the next run compares
  with the later one.

## SEO review fixes (D-172, 2026-12-05)

- **Why.** The owner's DataForSEO SEO review of jithendar.com, checked against production on 2026-12-05.
- **What changed.**
  - Duplicate posts (`lib/post-duplicates.ts`, `lib/posts.ts`, `post-files.ts`, the posts API, the editor): going
    live with another live post's title or meta description is refused with the existing address; admins may override
    in the editor; the API and file pushes refuse new drafts too; automation holds the post.
  - Technical audit (`seo-intel/technical.ts`): Cloudflare 403/429/challenges become one `crawler_blocked` warning
    instead of 1,053 errors; the AI crawler check says "can't verify" for refusals seen from the cluster.
  - Stuck drafts (`seo-intel/stuck-drafts.ts`, `internal-server.ts`, `orchestrate.ts`, seo-agent `runs.py`,
    `webapp.py`, `flows/weekly.py`): the agent's minute sweep releases drafts left `generating` with no run (the 21 in
    production on the first sweep after deploy); failed kickoffs and stopped weekly runs release their drafts.
  - GA4 (`seo-intel/jobs.ts`, `queries.ts`, status UI, `health.ts`): an empty sync is flagged `no_data`, naming the GA4
    measurement ID setting when it is empty.
  - SEO titles (`content/import.ts`, `seo-intel/handoff.ts`, `publish.ts`, `seo-agent/callbacks.ts`, the Editorial
    crew's output, `NewArticleReview.tsx`): import and push carry `seoTitle`/`seoDescription`; the crew proposes an
    SEO title that fills an empty one.
  - Sitemaps, feeds and llms.txt (`lib/seo/*`, `config/redirects.ts`) leave out redirected and gone addresses.
  - Admin MCP (`callbacks-v4.ts`, `seo-intel/keywords.ts`, `dataforseo.ts`, seo-agent `seo_data.py`, `mcp/admin.py`):
    `cannibalization` and `gaps` views return their own data with paging, gap rows carry DataForSEO numbers, tracked
    keywords return 10 Google results; MCP limits under 10 no longer turn into 50.
  - Docs: `docs/seo/DECISIONS.md` D-172, `MCP.md`, `OPERATIONS.md`, `FLOWS.md`, `CREWS.md`, `MANUAL_SETUP.md`,
    `ARCHITECTURE.md`, `docs/EDITOR.md`, `CONTENT_MODEL.md`, `SEO_ANALYTICS_ADS.md`; user guide (six lines).
- **Tests.** New: `post-duplicates`, `post-duplicates-ui`, `seo-mcp-keyword-views`, `seo-stuck-drafts`,
  `seo-agent/tests/test_stuck_drafts.py`; extended: technical audit, AI crawlers, sitemap, GA4 sync, importer, push,
  crews, MCP and contract tests. Fixtures that published two posts with one title or description now differ.
- **Commands.** See the pull request for the full runs (tsc, eslint, vitest, pytest, ruff, mypy).
- **Manual steps.**
  - Set the GA4 measurement ID (Admin settings → Integrations → Analytics, ads & consent); GA4 has had no tag since
    about Nov 10.
  - Allow the audit crawler (User-Agent `JithendarSEOAudit`) at Cloudflare, then Scan now.
  - Existing posts keep their missing SEO titles until their `seoTitle`/`seoDescription` are sent (a PATCH of those
    two fields, or Bulk SEO editing); a blanket `--update-live` push would also overwrite body and title of the ~22
    posts where Git and live differ.
  - After deploy, the agent logs `drafts_reconciled` once with about 21.
  - jithendar.com content pushes now fail (409) for a file whose CMS post was renamed or that duplicates a live post.
## UI polish, phase 5: shorter settings pages (2026-12-05)

- **Why.** Phase 5 of the UI/UX review: the long settings pages showed every row and every rarely changed block at
  full length, so what needs attention was below the fold.
- **What changed.**
  - Integrations directory (`components/admin/IntegrationDirectory.tsx`): with some services set up and others not,
    it lists those that are connected or need attention, says "Only those are listed below.", and ends with "N not set
    up and M not available are hidden. Show all". The other rows stay in the markup (`hidden`), so every
    `#integration-…` and group address still has its target: such an address shows all and scrolls to it. Filtering
    or searching always covers everything; with nothing set up, everything is listed as before.
  - AI & SEO → Robots.txt & AI crawlers (`RobotsSettings.tsx`): the 12-row table is "Per-crawler exceptions (none
    set)", folded until one is set (then open, "(2 set)"); the robots.txt preview is "Preview robots.txt", folded.
    Folded fields are still in the form, so saving keeps them.
  - Editorial calendar → Settings → Article generation: on Image & video generation, "Adding or changing a model"
    and "Style presets (N offered, M off)" are folded. Generation limits (`RuntimeSettings` `fold`, only for that
    group) shows "Show the N settings (all at their defaults)" while every limit is at its default; once one is set
    the form is always open, so a value in effect is never hidden.
- **Not changed.** The other sections of Article generation (research checks, AI & drafts, images in drafts, labels,
  alt text): short, or changed often enough to stay open.

## UI polish, phase 4: design-system consistency (2026-12-05)

- **Why.** Phase 4 of the UI/UX review: status colours hand-tuned in every file, states drawn several ways, help text
  with "Not set." run on, raw units in forms, and small admin details.
- **What changed.**
  - Status tokens (`app/theme-tokens.css`): `danger` / `success` / `warning` / `info`, each with `text-`, `-strong`,
    `-soft`, `-muted` and `-line`, light and dark. A codemod replaced 458 exact light + `dark:` pairs (916 classes in
    127 files) with them; only pairs in the same static class string were touched, so a conditional's branches were
    never mixed. Raw red/amber/emerald/sky status classes: about 1,270 → 291 (one-off hovers, dots, solid fills).
    `docs/DESIGN_SYSTEM.md` documents the tokens.
  - `StatusPill` (`components/admin/ui.tsx`): `STATUS_TONE` maps all 47 states to seven fixed tones (`PILL_TONES`,
    from the tokens); unknown states stay neutral as before. The SEO `Badge` tones use the tokens too.
  - Runtime settings (`components/admin/RuntimeSettings.tsx`, `runtime-status.ts`): a group with nothing set says
    "Using defaults" unless it needs a key ("Not configured"); where a value comes from is its own line under the
    help ("Using the default.", "No key stored.") instead of "Not set." appended to it.
  - Readable units (`lib/setting-units.ts`, `Field.scale`): profile pictures' largest upload in MB, the image timeout
    in seconds, the video timeout in minutes; entered and shown in that unit, checked and stored in the variable's
    own (bytes, milliseconds), so saved values and deployment variables are unchanged.
  - "Turn OFF this site's own media library (R2)" is now "Offer this site's own media library (R2) as a destination",
    ticked by default (`Field.invert`; the variable is still `VIDEO_DEST_R2_DISABLED`).
  - Backups: the hour hint follows the saved hour in the site's time zone ("21:00 UTC is 02:30 GMT+5:30
    (Asia/Kolkata), the next day") instead of a fixed "21 UTC = 02:30 IST"; the bucket card's buttons are "Save and
    test" first and "Save without testing", with the reason beside them while storage is not set up; a switched-off
    bucket shows "Off", not "Read".
  - Invoices settings: "Before you send" says "below" instead of linking to the page it is on.
  - Admin bar: the initials avatar has its own colours on the always-dark bar (6.7:1).
- **Not changed.** One layout for Editorial calendar → Settings and Admin → Settings: D-166 and D-169 keep the two
  workspaces separate on purpose; both already use the vertical list. A decision for the owner, not polish.
- **Tests.** `tests/ui-polish.test.ts` (units, group states and sources, pill tones without raw colours, the UTC hour
  hint); `tests/security-admin.test.ts` (avatar size in MB, the inverted checkbox stores and clears the switch).
- **Commands.** `npx tsc --noEmit`: pass. `npm run lint`: 0 errors (the 6 warnings in `src/lib/reports/`). `npm test`:
  194 files, 2161 passed, 1 skipped. `next build`: pass. Screenshots (light and dark, signed in): Users & access → Profile pictures,
  Storage → Video destinations, System → Backups, Billing & payments, Integrations, the admin bar.

## UI polish, phase 3: homepage and navigation (2026-12-05)

- **Why.** Phase 3 of the UI/UX review: the homepage's first screen, topics and footer.
- **What changed.**
  - Introduction buttons (`components/sections/HomeSections.tsx`): one filled main button; the second is an outlined
    button from `sm` and a text link on phones; the third is always a text link. A phone's first screen now reaches
    "Latest writing" (it was three stacked full-width buttons).
  - "Start here" (`hero.startHere`, schema default `[]`, so saved configurations parse unchanged): up to four
    hand-picked articles beside a left-aligned, text-only introduction from `lg`, where the right half was empty.
    Picked in Appearance → Homepage → Introduction (the hand-picked articles picker, now with a limit and label).
    Unpublished picks drop out; with none, nothing changes. Hidden on phones, where it would push the articles down.
  - Topic cards: fewer than three articles say "New topic" rather than "1 article" (`lib/topic-count.ts`).
  - Footer: a column with more than six links (every topic) takes two grid tracks from `lg`, so its two inner
    columns are no longer squeezed into one track (`components/SiteFooter.tsx`); only while the row fits in four.
- **Not changed.**
  - Email subscription: the CMS has no newsletter service (Appearance → Homepage says so); subscribers, double
    opt-in, unsubscribe and sending are a feature of their own, not polish.
  - Cover styles: each image purpose already has its default look (covers: explainer); mixed looks are per-article
    choices, so the fix is content: one look for covers, and regenerate the ones that differ.
- **Also.** `seo-agent/tests/test_console.py`: the schedules SQL test leaves out the D-170 job flows (master's CI was
  red since #323; separate PR, merged into this branch).
- **Tests.** `tests/ui-polish.test.ts`: topic count labels; `startHere` default for older configurations, at most
  four article paths, no external URLs.
- **Commands.** `npx tsc --noEmit`, eslint on the changed files: pass. `npm test`: 192 files, 2150 passed, 1 skipped. `next build`: pass.
  Screenshots of `/` (desktop 1440, phone 390) with and without "Start here" picks on the seeded database.

## UI polish, phase 2: article reading (2026-12-05)

- **Why.** Phase 2 of the UI/UX review: what a reader sees on an article page.
- **What changed.**
  - AI images: the default Infographic look no longer asks for titles, banners or captions it cannot spell (the
    composition is visual groups joined by arrows, and areas are filled with icons, never with lines standing in for
    text); `lib/media-gen/catalog.ts`. For any look without words, the image reviewer is now told "This look has no
    words", so lettering gets the image turned down (`seo-agent/app/crews/visual.py`). Customised presets keep their
    own text.
  - Dark mode: raster images in articles, and covers (`.dim-in-dark`), are dimmed slightly (brightness 0.86) and
    shown at full brightness on hover or focus; SVGs are left alone (`app/globals.css`, `components/CoverImage.tsx`).
  - Covers: the "AI-generated image" pill on cards is a compact "AI" mark with a spark icon; the full label stays
    for screen readers and as its tooltip.
  - Author photo: an author profile shows its account picture (Better Auth `user.image`, the same rules as
    `UserAvatar`: `/media/…` or Google and GitHub avatars) in the byline, author card, author page and the home
    page's editor card, and in Person JSON-LD (`lib/content/db-source.ts`, `schema.ts`, `seo/jsonld.ts`).
  - Section links: every h2/h3 with an id gets a "#" link (shown on hover or focus, faint on touch screens);
    `lib/mdx/headings.ts` `headingAnchors()`, after the table of contents is collected, so contents stay clean.
  - Reading progress: a 3px bar under the header fills as the article body is read (`components/ReadingProgress.tsx`,
    decorative, hidden in print and from assistive technology, not on previews).
  - Contents on mobile and series next/previous already existed: nothing to add.
- **Tests.** `tests/ui-polish.test.ts`: section links (exact HTML, clean contents, no h4 links), author photo in
  JSON-LD (only allowed hosts, absolute URL). `tests/media-generation.test.ts`: the Infographic avoid list.
  `seo-agent/tests/test_media_flow.py`: the no-words rule only for looks without words.
- **Commands.** `npx tsc --noEmit`: pass. eslint on the changed files: pass. `npm test`: 2139 passed, 1 skipped.
  seo-agent `pytest`: 927 passed, 20 skipped; `ruff check`, `mypy`: pass. `next build`: pass. Screenshots of
  `/blog/e2e-ingress-tls` (light, dark, mobile) and `/authors/e2e-admin` on the seeded database.

## UI polish, phase 1: diagrams, profile labels, Sign in, admin directions (2026-12-05)

- **Why.** A UI/UX review of the live site and every Admin settings group (screenshots at 1440 px and on a Pixel 7)
  found small, low-risk defects; this is the first of five phases.
- **What changed.**
  - Diagrams: new `src/lib/mermaid-theme.ts` (the brand and neutral tokens as hex, Mermaid's `base` theme, the page's
    own font); `components/MermaidBlock.tsx` uses it instead of Mermaid's `default` / `dark` themes (lavender boxes,
    yellow groups, Trebuchet MS).
  - Profile links: new `src/lib/social-label.ts` (GitHub, LinkedIn, X …; other hosts as the bare host), used by the
    home page's editor card (was "Github", "Linkedin" from the host name) and the author page (was "github.com").
  - Header: the signed-out "Sign in" is an outlined control (`components/AccountMenu.tsx`), no longer a filled accent
    button competing with the page's calls to action.
  - Admin directions that named old places: Razorpay and Cal.com are in Settings → Integrations (not "Payments &
    bookings"; `sections/invoices.tsx`, `admin/payments`, `admin/bookings`, `admin/invoices/parts.tsx`); the bucket is
    Settings → Integrations → Cloudflare R2 / Amazon S3 (not "Media & storage"; `parts.tsx`, `sections/backups.tsx`);
    Invoices is Settings → Billing & payments → Invoices; Email's test message links to Integrations → Email delivery
    (there is no "Provider section" since D-169).
  - Backups' schedule form is two columns (was four from `xl`, which cut "Off (manual only)" and "The whole site
    (database + files)").
  - A group whose only section draws the group's heading (Python practice) shows its "Connections used here" card
    after the section, so the page opens with its title (`settings/[category]/page.tsx`).
- **Not changed (needs the owner).** The header's "Blog" button duplicates "Articles": it is Appearance → Header →
  button, a published design setting in the database (off by default), so it is switched off there, not in code.
- **Tests.** New `tests/ui-polish.test.ts` (labels; the Mermaid config: base theme, strict security, font, both
  palettes, hex only).
- **Commands.** `npx tsc --noEmit`: pass. eslint on the changed files: pass. `npm test`: 191 files, 2137 passed, 1
  skipped. `next build` (SITE_DIR=../jithendar.com): pass (the 24 "runtime settings read failed" warnings are the same
  as before: no database during the build).
- **Checked in Chrome** (production build, seeded PGlite): header signed out at 1440 px light and dark and on a Pixel 7;
  the backup selects fit (377 px, nothing hidden); Python practice opens with its heading; Billing & payments, Email,
  System, Payments, Bookings and Invoices show the new directions and none of the old. The diagram theme was checked by
  rendering a real diagram (the Kiali article's) with the old and the new configuration: Inter, brand blue / navy.
  The author page and the editor card could not be rendered locally (no published articles in a local database); their
  labels are covered by the unit test.

## Admin settings as one workspace with a vertical list of groups (D-169, 2026-12-04)

- **Why.** The owner's brief: refactor Admin Settings to the vertical navigation of Editorial calendar → Settings
  (D-166), with no nested horizontal tabs, every setting in a clear group, the two workspaces separate, and every form,
  API, store and permission kept.
- **What changed.**
  - `src/lib/settings-areas.ts`: eleven Admin settings categories under three headings (`SETTINGS_GROUPS`: Site &
    people, Connections & AI, Security & operations); new `appearance` (its section from General, now "General") and
    `security`; "Payments & bookings" is "Billing & payments"; sections in category order; `settingsMenuItems` without
    "All settings"; `DEFAULT_SETTINGS_CATEGORY`, `settingsSectionAnchor`; `pinned` and `groupSettingsCategories`
    removed.
  - The workspaces' navigation (`components/editorial/WorkspaceNav.tsx`, D-168) gains an optional search over every
    section and field name, a footer line and sub-headings under the open item; Admin settings uses it with
    `unsaved`. New `components/admin/OldTabLinks.tsx` (old `#tab-` links) and `AdminSettingsWorkspace.tsx` (heading, list,
    group heading) and `app/admin/settings/stacked.tsx` (stacked sections, shared with the calendar's page).
  - `app/admin/settings/[category]/page.tsx`: all of a group's sections stacked, `?section=` scroll and message in the
    section, AI & SEO under its four headings, record and tool pages at the end of Billing & payments and System &
    operations (`lib/settings-pages.ts`); unknown category → General. `/admin/settings` → General (`?q=` kept).
  - Integrations: `IntegrationDirectory.tsx` is a compact list (row per integration, Details on demand, Find / State /
    Group); Configure opens the form under its row (`IntegrationsDirectory`, `rowOfSection`); only that form loads.
  - New `sections/security.tsx` (read only) and `lib/auth-policy.ts` (session lengths and sign-in rate limits, used by
    `lib/auth.ts` and the section). `ownHeading` on the 20 Admin settings renders that draw their own heading.
  - Removed `components/admin/SettingsHub.tsx` and `SettingsDirectory.tsx`. Menu: the Settings group lists the groups.
  - User guide (Settings, Security & privacy settings, Appearance & theme settings, Connected services, the tour),
    `docs/ADMIN_MENU.md`, `docs/SETTINGS.md` (section 5: every section before and after), D-169.
- **Tests.** `settings-area` (every group drawn with all its sections, each heading once, no duplicate ids, no tab row;
  `?section=` message in its section; AI & SEO headings; Integrations rows and the open form; redirects; the agent
  notice; `/admin/settings`; the two workspaces share no section; Security & privacy reads the enforced limits),
  `integrations-directory` (every Integrations section has a row; the list), `settings-reorg` (headings, the
  workspace nav and its search), `settings-sections` (select, unsaved changes, `#tab-` links, field focus),
  `seo-settings-ui`, `admin-nav`, `user-guide`.
- **Commands.** `npx tsc --noEmit`: pass. `npm run lint`: 0 errors (6 warnings in `src/lib/reports/`, unchanged code).
  vitest (SITE_CONFIG_DIR=tests/fixtures/site, content/ copied): 2128 passed, 1 failed = `tests/site-files.test.ts`,
  which needs SITE_CONFIG_DIR unset and passes alone without it (5/5). `next build`: pass.
- **Checked in Chrome** (production build, `next start`, seeded PGlite, Playwright): 15 pages (every group, an open
  integration, a `?section=` with its message, the calendar's two) × 1440 / 1280 / 1024 / 820 / 390 / 320 px: no
  horizontal scroll, nothing past the right edge, no tab row, the list from 1024 and the select below; `/admin/settings`
  and `?q=` open General with the search filled; group links navigate without a full load, back / forward / refresh
  keep the group; section links land under the sticky header; `?section=` scrolls to the section with its message (the
  last section of a short group as far as the page scrolls); the search finds a section in another group and Enter
  opens it; Configure opens the form under its row without a full load, Close puts it away; the State filter; the list
  stays in view while AI & SEO scrolls; unsaved changes ask before leaving; the phone's select. Found and fixed on the
  way: an open integration scrolled its form to the top and its row (name, state, Close) out of view; it now scrolls
  to the row. The only console errors were 429s from Better Auth's session rate limit during the sweep.

## Editorial calendar → SEO as one workspace with a vertical list (D-168, 2026-12-04)

- **Why.** The owner's brief: no nested horizontal tabs on Keywords, Recommendations and the other SEO pages under the
  Editorial calendar; a vertical secondary navigation instead, filters as a filter bar.
- **What changed.**
  - New `src/lib/seo-workspace.ts` (the list: 8 keyword views + Tracked keywords; Recommendations, Content audit,
    Internal linking, Content analytics), `src/components/editorial/SeoWorkspace.tsx`,
    `src/components/editorial/WorkspaceNav.tsx` (D-166's navigation made generic; `ContentSettingsNav.tsx` now wraps
    it) and `src/components/seo/FilterBar.tsx`.
  - Keywords, Tracked keywords, Recommendations, Content audit, Internal linking and Content analytics pages drawn in
    the workspace; Keywords' view row and `CalendarViews`' SEO row removed; Recommendations' status/category and
    Content audit's Articles/News as filter chips.
  - `KeywordTable`: the Query column keeps a readable width beside the list (found in the browser check).
  - User guide (calendar, keywords, recommendations, content audit), `docs/ADMIN_MENU.md`, D-168.
- **Tests.** New `tests/seo-workspace.test.ts`; `tests/editorial-views.test.ts` (no tab rows on any SEO page, the list
  in order with the current entry, view links keep filters, every Keywords filter and button, the phone select,
  Recommendations' and Content audit's filter bars, the other pages in the workspace).
- **Commands.** `npx tsc --noEmit`: pass. `npm run lint`: 0 errors (6 warnings in `src/lib/reports/`, unchanged code).
  vitest (SITE_CONFIG_DIR=tests/fixtures/site): 2123 passed, 1 failed = `tests/site-files.test.ts` (needs
  SITE_CONFIG_DIR unset; passes alone). `next build`: pass.
- **Checked in Chrome** (production build, `next start`, seeded PGlite, Playwright): Keywords opens on All queries
  with no tab rows; a Contains filter survives switching to Rising, client-side; the view heads the page; Recommendations'
  Status and Category chips combine and are marked, Generate now kept; Content audit's News chip; Content settings
  still lists its groups and sections; 7 SEO pages × 1440, 1280, 1024, 820 and 390 px without horizontal scroll (list
  from 1024, select below); the phone select opens an entry; no console errors. The seeded pages are too short to
  scroll, so stickiness was checked in D-166 on the same component.
## A release is a rolling update, not a restart (D-167, 2026-12-04)

- **Why.** The owner: "moks-cms should rolling update not restart". The D-166 release (website only) restarted all five
  workloads in namespace jithendar, including the practice executor and the SEO agent, whose images had not changed.
- **What changed.** Job `restart` → `rollout`: it resolves `moks-cms:latest` and `moks-cms-runner:latest` to digests
  (ghcr.io, anonymous), then `scripts/rollout-update.py` sets the containers that run either image to
  `<image>@sha256:<digest>` (`kubectl set image`) and waits for each rollout; the web app first, the agent once it is
  ready. A workload already running that digest, or running neither image, is not touched. `scripts/rollout-restart.py`
  (moks-cms's copy) deleted; `scripts/tests/test_rollout_update.py` (15 tests) runs in job `check`;
  `changed-images.mjs`: the new script and `scripts/tests/` release nothing.
- **Checked.** Against the live cluster with a kubectl wrapper that passes `get` through and only prints `set`/`rollout`:
  with today's `:latest` digests nothing is touched (the pods already run them); with a new website digest only
  `jithendar-com` and `jithendar-com-worker` are set, the agent and the practice executor are not. The workflow's two
  steps run the same way locally (digests from ghcr.io match the pods' imageIDs). `kubectl auth can-i --as
  github-ci-restarter`: get, list, watch, patch deployments and list pods = yes. Server-side dry run of
  `set image … @sha256:` accepted. actionlint clean.
## Editorial calendar → Settings as one workspace with a vertical list of groups (D-166, 2026-12-04)

- **Why.** The owner's brief: replace the nested rows of tabs on `/admin/calendar/settings` with a vertical secondary
  navigation, keeping every setting and behaviour.
- **What changed.**
  - New `src/lib/content-settings.ts` (the groups: six editorial headings, Content & publishing, Content sources,
    Content topics, Profiles & playground), `src/components/editorial/ContentSettingsNav.tsx` (sticky list from `lg`,
    select below, unsaved-changes guard, scroll to `?section=`), `ContentSettingsWorkspace.tsx` (header, calendar tabs,
    navigation, group heading).
  - `calendar/settings/page.tsx`: one group at a time, all its sections stacked, `?group=` / `?tab=` / `?section=`;
    flash shown in the saved section. `CalendarViews`: no Settings row. `settingsCategoryHref("content")` →
    `?group=content`.
  - Content sources / topics / profiles pages drawn in the workspace (same addresses). `ProfileStudio` takes a `kind`:
    writing then image profiles, no tabs; heading ids from `useId`.
  - Removed `components/news/ContentNav.tsx` (a Newsroom-era tab strip above every /admin/content/* page, found in the
    browser check); Content flows is a button on Content sources. `SettingsForm` with `only`: `pb-2` instead of
    `pb-24` (gap between stacked sections).
  - `SectionImpl.ownHeading` for the 12 sections whose render draws its own heading. Icons search, send, megaphone,
    history, rss, tag, profile in `menu-icons.tsx`.
  - User guide (calendar, tour, FAQ, content flows), `docs/ADMIN_MENU.md` (inventory table: every old tab → its group),
    `docs/SETTINGS.md`, D-166.
- **Tests.** New `tests/content-settings.test.ts`; `editorial-views` (workspace, no tab rows, groups in order, select,
  `?tab=`, `?section=` flash, headings once, no duplicate ids, the three pages, profiles without tabs); `settings-area`
  (every content section through the page: one heading, its anchor, no duplicate ids, `?group=sources` redirect);
  `editorial-settings`.
- **Commands.** `npx tsc --noEmit`: pass. `npm run lint`: 0 errors (6 warnings in `src/lib/reports/`, unchanged code).
  vitest (SITE_CONFIG_DIR=tests/fixtures/site, content/ copied): 2121 passed, 1 failed = `tests/site-files.test.ts`,
  which needs SITE_CONFIG_DIR unset and passes alone without it (5/5). `next build`: pass.
- **Checked in Chrome** (production build, `next start`, seeded PGlite, Playwright): hydration; `?section=` scrolls to
  the section with the message in it; group links navigate without a full load, highlight, back / forward / refresh
  keep the group; section links land under the sticky header; the list stays in view; unsaved changes ask before
  leaving; the three pages in the workspace, no old tab strip; profiles without tabs; the phone select; 7 pages × 1440,
  1280, 1024, 820 and 390 px without horizontal scroll (list from 1024, select below). Found and fixed on the way:
  ContentNav, the SettingsForm gap, and a doubled anchor offset (the admin-wide `scroll-margin-top` meant for the
  Settings area's sticky section header; the sections set 1 rem inline). `next dev` reload-looped on every admin page
  in that worktree (HMR "rebuilding" on each load), so the checks ran on the production build.

## A release restarts namespace jithendar (D-165, 2026-12-04)

- **Why.** The owner asked that a moks-cms image build restart every Deployment, StatefulSet and DaemonSet in namespace
  jithendar, found dynamically, instead of a person running jithendar.com's deploy with the right `restart` choice.
- **What changed.** New job `restart` in `ci-moks-cms.yml` after `publish`: SSH tunnel to the Contabo API
  (`.github/actions/contabo-k3s-api`, copied from jithendar.com), then `scripts/rollout-restart.py` lists the workloads,
  restarts the web app's first and the rest once those are ready, and waits for each. `scope` no longer outputs
  `restart`; the release summary no longer asks for a manual deploy. `scripts/rollout-restart.py` is in
  `scripts/changed-images.mjs`'s "neither" list.
- **Files.** `.github/workflows/ci-moks-cms.yml`, `.github/actions/contabo-k3s-api/action.yml`,
  `scripts/rollout-restart.py`, `scripts/changed-images.mjs`, `tests/changed-images.test.ts`, docs.
- **Manual steps.** Merge jithendar.com's pull request (it adds `kubernetes/86-ci-restarter.yaml`), then
  k8s-deployments' (moks-cms in `contabo-k3s/ci-access.yml`), then run k8s-deployments → Actions → Contabo k3s CI
  access. Until then job `restart` warns that `CONTABO_K3S_RESTART_TOKEN` is not set.

## The admin menu in two parts: Editorial calendar and Admin settings; content settings only in the calendar (D-164, 2026-12-04)

- **Why.** The owner's brief: all content-related settings only inside an Editorial Calendar section, Admin Settings a
  separate area (collapsed by default) with no content creation, editing or SEO query tools; Keywords, content gaps,
  cannibalization and the other SEO content tools reachable only inside Editorial Calendar; the calendar able to
  schedule posts against keywords; month, week and day views.
- **What changed.**
  - Sidebar (`lib/admin-menu.ts`, `components/admin/AdminNav.tsx`): two parts, each a heading that opens and closes
    its groups. **Editorial calendar** (open): Calendar, Posts, Keywords, Media, Pages, Comments, SEO tools.
    **Admin settings** (closed): Dashboard, Users, Billing, Appearance, Tools, AI & automation, Settings, Practice.
    The choice is kept in the `admin_nav` cookie (`sections`); the part holding the current page is open; a closed
    part shows its badge total; in the icons-only menu both are open. Filter menu also matches a part's name.
  - AI & SEO split: Keywords (Keyword opportunities, Striking distance, Content gaps, Cannibalization, Tracked keywords)
    and SEO tools moved to the calendar; the rest is **AI & automation**. The SEO agent module owns `ai`, `keywords`
    and `seo`. Labels that named a moved page ("AI & SEO → Flows", "Settings → Editorial calendar → …") say where it
    is now.
  - Content settings only in the calendar: `settingsHref`/`settingsCategoryHref` for Editorial calendar and Content &
    publishing give `/admin/calendar/settings…` (forms save back there), `/admin/settings/editorial|content` redirect
    there with their query (`calendarSettingsTarget`), and the Settings area no longer lists them (one pointer card).
    Fixed on the way: `movedTo` would have built `?tab=content?section=…` for a Content & publishing section.
  - Calendar tabs: a new **SEO** tab (Keywords, Recommendations, Content audit, Internal linking, Content analytics);
    Settings keeps Content settings, Content sources, Content topics, Profiles & playground. Tracked keywords shows the
    SEO row. No "Open in Settings" on Content settings (it is the only home now).
  - Target keyword: Add an item has a Target keyword field (`primaryKeyword`, stored in the brief the planning crew,
    the writer and the publish checks already read), the item's Brief edits it, the card shows it with a link to
    Keywords (`?q=`). Keywords has **Plan in calendar** per query (`/admin/calendar?keyword=…`); Draft new article
    stores the query as the target keyword. Day view (`?view=day&day=`), opened from a day's number.
- **Files.** `src/lib/admin-menu.ts`, `src/components/admin/AdminNav.tsx`, `src/components/admin/menu-icons.tsx`,
  `src/app/admin/layout.tsx`, `src/lib/modules.ts`, `src/components/admin/ModuleGate.tsx`, `src/lib/settings-areas.ts`,
  `src/app/admin/settings/page.tsx`, `src/app/admin/settings/[category]/page.tsx`,
  `src/app/admin/(growth)/calendar/page.tsx`, `src/app/admin/(growth)/calendar/settings/page.tsx`,
  `src/components/editorial/CalendarViews.tsx`, the SEO pages' tab rows (`keywords`, `keywords/tracked`,
  `recommendations`, `content-audit`, `links`, `content/analytics`), `src/components/seo/NewCalendarItem.tsx`,
  `src/components/seo/CalendarItemFields.tsx`, `src/components/seo/KeywordTable.tsx`, `src/lib/seo-intel/calendar.ts`,
  `src/app/api/admin/seo/calendar/route.ts`, `src/app/api/admin/seo/keywords/actions/route.ts`, `src/lib/user-guide.ts`,
  label-only edits in ~70 files, tests (`admin-nav`, `crew-jobs-admin`, `settings-area`, `integrations-directory`,
  `runtime-settings-pages`, `editorial-settings`, `editorial-views`, `crewai-catalog-ui`, `seo-intel-api`),
  `docs/ADMIN_MENU.md`, `docs/SETTINGS.md`, `docs/seo/DECISIONS.md` (D-164), `AGENTS.md` (rule 10's path).
- **Commands.** npx tsc --noEmit: pass. npm run lint: 0 errors (6 warnings in reports/, unchanged code). vitest (SITE_CONFIG_DIR=tests/fixtures/site, content/ copied): 2109 passed, 1 failed = tests/site-files.test.ts, which needs SITE_CONFIG_DIR unset and passes alone without it (5/5). next build: not run locally (CI builds).
- **Not changed / open.** Page addresses (no redirects needed: AI & SEO never had addresses of its own); roles; `/admin`
  is still the Dashboard and where sign-in lands. The SEO agent's own log lines still say "Settings → Editorial
  calendar → …" (left out so this change does not rebuild the agent image).
- **Checked in Chrome** (next dev, seeded PGlite, Playwright) at 1440, 1024 and 390 px: /admin/calendar, /admin,
  /admin/keywords?view=gaps, Content settings, /admin/settings and /admin/settings/editorial (redirects to the
  calendar): no horizontal scroll; Editorial calendar open, Admin settings closed except on its own pages.

## Search Console ideas respect the article that already ranks (D-163, 2026-12-04)

- **Why.** The source of the "Next.js vs Traefik" idea: content ideas took every page-two Search Console query as
  new-article demand without looking at which page ranks; the content-gap rule judged "loosely about" from an
  article's title and tags only. PR 3 of the topic validation plan.
- **What changed.** `articleCoversQuery` in `rules.ts`. Content ideas leave out a page-two query whose ranking page is an
  article that already answers it. The content-gap rule no longer calls such a query a gap.
- **Files.** `src/lib/seo-intel/rules.ts`, `src/lib/seo-intel/promotion/store.ts`, `tests/seo-intel-recs.test.ts`,
  `tests/seo-promotion.test.ts`, `docs/seo/DECISIONS.md`.
- **Manual steps.** None.

## Topic research: topic_validation_flow and the Topic validation crew (D-162, 2026-12-04)

- **Why.** The owner asked for a flow that researches a topic before it is added to the calendar, so only valid ones
  get there. PR 2 of the topic validation plan (D-161 was the cheap checks).
- **What changed.**
  - Agent: `topic_validation_flow` (load → context → review → report → plan) and the Topic validation crew (one
    reviewer, read-only tools, one topic per run). Rules in `decide`: held when the review did not finish (never let
    through), rejected on a false premise or too few sources, routed when an existing article should answer it.
  - Selection hands its selected topics to it when "Research each topic before it is planned" is on, and plans nothing
    itself; plan and calendar code moved to `app/flows/topic_planning.py` for both flows.
  - moks-rag: optional `RAG_REPOS_COLLECTION` (empty = off), query-only, for the author's repositories.
  - Web: setting `editorial_validation.research`; callbacks `/editorial/validation/topics` and `/result`; Topics →
    Check and "What the research checked"; facts and caveats go into the calendar entry's notes.
- **Files.** `seo-agent/app/flows/topic_validation.py`, `seo-agent/app/flows/topic_planning.py`,
  `seo-agent/app/crews/topic_validation.py` (new), `seo-agent/app/flows/editorial_selection.py`,
  `seo-agent/app/flows/__init__.py`, `seo-agent/app/crews/config.py`, `seo-agent/app/moks_rag.py`,
  `seo-agent/app/config.py`, `seo-agent/app/main.py`, `seo-agent/app/flows/base.py`, `seo-agent/app/webapp.py`,
  `seo-agent/app/metrics.py`, `src/lib/editorial/validation.ts`, `src/lib/editorial/ranking.ts`,
  `src/lib/editorial/discovery.ts`, `src/lib/seo-agent/internal-server.ts`, `src/lib/seo-agent/skills.ts`,
  `src/lib/seo-agent/client.ts`, `src/lib/crewai/flows.ts`, `src/app/api/admin/editorial/topics/[id]/route.ts`,
  `src/app/admin/(growth)/calendar/topics/page.tsx`, `src/components/editorial/TopicValidationCard.tsx`,
  `src/lib/user-guide*.ts`, tests, docs.
- **Manual steps.** After release: Settings → Editorial calendar → Topic validation → tick "Research each topic before
  it is planned". For repository facts: moks-rag's rag-api access policy must let `moks-seo-agent` read
  `github_repos`, then set `RAG_REPOS_COLLECTION=github_repos` on the seo-agent (restart). Configuration → Write to Git
  adds the new crew to crewconfig.

## Topic validation: a quality gate before the editorial calendar (D-161, 2026-12-04)

- **Why.** The owner asked for a check on each topic before it reaches the calendar, and for a suggestion to update an
  existing article (Content audit or Technical SEO) when one already covers it. "Next.js vs Traefik" was planned and
  drafted although Search Console already showed "next.js vs traefik" on /projects/nextjs-site-on-kubernetes
  (position 10.5).
- **What changed.**
  - Settings → Editorial calendar → Topic validation (`editorial_validation`): switch (off by default), minimum Search
    Console impressions and minimum search volume (empty), what to do without demand data (let through).
  - `shortlist` validates each topic it would select (a person's Select too): an article in the top 20 for its query →
    `content_update` recommendation on it (Content audit, Recommendations); two or more → `cannibalization`
    (Technical SEO → From topic validation); below a demand minimum → rejected. News is only checked for repeats.
  - Topics → "Update instead" lists routed topics with where their suggestion is; **Add anyway** skips the checks for
    one topic (audited) and starts selection.
  - Migration 0072: `validation`, `validated_at`, `recommendation_id` on `seo_topic_candidates`, status `routed`.
  - `storeCandidate` is the one writer of recommendations (daily rules and the gate). `TOP_POSITIONS` (20) is shared
    with the content-gap rule.
  - editorial_selection_flow's score step logs what validation decided. Metric
    `moks_editorial_topic_validation_total{outcome}`.
- **Files.** `src/lib/editorial/validation.ts` (new), `src/lib/editorial/ranking.ts`, `src/lib/editorial/discovery.ts`,
  `src/lib/seo-intel/recommendations.ts`, `src/lib/seo-intel/rules.ts`, `src/lib/seo-intel/drafts.ts`,
  `src/lib/metrics.ts`, `src/app/api/admin/editorial/validation/route.ts` (new),
  `src/app/api/admin/editorial/topics/[id]/route.ts`, `src/app/admin/settings/sections/topic-validation.tsx` (new),
  `src/components/editorial/TopicValidationCard.tsx` (new), `src/app/admin/(growth)/calendar/topics/page.tsx`,
  `src/app/admin/(growth)/technical/page.tsx`, `src/app/admin/(growth)/recommendations/page.tsx`,
  `src/lib/settings-areas.ts`, `src/lib/user-guide*.ts`, `src/lib/seo-agent/skills.ts`,
  `src/db/migrations/0072_topic_validation.sql`, `src/db/rollback/0072_topic_validation.down.sql`,
  `seo-agent/app/flows/editorial_selection.py`, tests, `docs/seo/EDITORIAL_AUTOMATION.md`, `docs/SETTINGS.md`,
  `docs/seo/DECISIONS.md`.
- **Commands run.** `vitest run tests/editorial-validation.test.ts` (15 new) and 20 related suites: 206 passed. `tsc
  --noEmit`, `eslint` on the changed files: clean. seo-agent `pytest` test_editorial_selection, test_contract,
  test_editorial_discovery, test_skills, test_editorial_feedback: 36 passed; `ruff check`: clean.
- **Manual steps.** After release: switch it on in Settings → Editorial calendar → Topic validation and set the demand
  minimums if wanted. Nothing changes until then.

## The crew token cap does not count cache reads (D-160, 2026-12-04)

- **Why.** The Editorial Calendar item "Next.js vs Traefik: Different Layers, and How They Fit Together" showed "The
  draft has 1 fact-check error(s). · description: Too small: expected string to have >=50 characters". Run #22 had
  stopped at "crew token cap 300000 reached" in the writer step, so the reviewer and the SEO editor never ran and the
  meta description stayed empty. The researcher's 11 calls used 227k tokens, 188k of them cache reads of its own
  transcript, which the cap counted like fresh input. Runs #18–#23 all hit the cap.
- **What changed.** The cap counts input, cache writes and output (`Usage.capped_tokens`), not cache reads. Reported
  tokens (run history, metrics, usage rows) are unchanged. The Settings help for "Tokens per crew run" says so.
- **Files.** `seo-agent/app/llm.py`, `seo-agent/app/crews/common.py`, `seo-agent/app/config.py`,
  `seo-agent/app/admin_settings/groups/agent_limits.py`, `seo-agent/tests/test_crews.py`, `docs/seo/COSTS.md`,
  `docs/settings/seo-agent.md`, `docs/seo/DECISIONS.md`.
- **Commands run.** `ruff check app tests`, `mypy app`: clean. `pytest` (full seo-agent suite): 903 passed, 22
  skipped, 7 failed; the 7 are the LightGBM tests that cannot load `libomp` on the Mac (master too). The two new
  tests fail with the old check.
- **Manual steps.** After merge and release: deploy jithendar.com with `restart: crews` (run pods use the agent's
  build). Then Generate again on the two calendar items that failed validation: "Next.js vs Traefik" (0429eb03) and
  "Terraform & IaC" (2b603ff7).

## Editorial calendar: one row of tabs, and the content pages under its Settings tab (D-159, 2026-12-04)

- **Why.** The owner asked for the calendar's tabs as "scheduled unscheduled published all pipeline topics results",
  then a Settings tab after Results with the content pages below it, deleted from AI & SEO. The page had two rows:
  Calendar · Pipeline · Topics · Results (pills, D-155/D-156), then All · Unscheduled · Scheduled · Published.
- **Tabs.** One row: Scheduled, Unscheduled, Published and All filter the calendar's list (with their counts and the
  current filters), a divider, then Pipeline, Topics, Results and Settings. The row never wraps: where it is too wide
  (a phone, or beside the sidebar at 768 px) it scrolls sideways and brings the current tab into view. The calendar
  opens on **Scheduled** (no `?phase=`); All is `?phase=all`, and the filter form keeps it. The Unscheduled tab has no
  month or week grid (its items have no date). Links to an item (`#item-<id>` from Pipeline, Topics, the topic ranking
  card, and the "SEO agent is writing" banner when the item is on another tab) open it under All. Links that already
  chose a phase ("Show them", "drafts ready to schedule") go to `?phase=all`; System status's `?due=past` lands on
  Scheduled, where past-due items are (they have a date). Each phase tab says what an empty list means.
- **Settings.** A second row: Content settings, Content sources, Content topics, Profiles & playground, Content
  analytics, Keywords, Recommendations, Content audit, Internal linking. Content settings (`/admin/calendar/settings`,
  was a redirect) is tabbed all the way down ("inside settings everything should be tabbed"): a tab per group of
  Settings → Editorial calendar plus Content & publishing, then a tab per section with its form (Settings' own section
  renders, so a setting still has one implementation, D-106). `?section=<id>` opens that section's tab; a section of
  another category redirects to Settings. The calendar's settings links (header button, policy banner, Topics,
  Results) open these tabs. Shared `TabRow` (`src/components/editorial/TabRow.tsx`): one row, scrolls sideways where
  it does not fit, current tab scrolled into view. The eight pages draw both rows under their own
  header. They are no longer in the menu: removed from `app/admin/layout.tsx` and `lib/admin-menu.ts`, and
  `MENU_HOMES` marks Editorial calendar as current on them. "Topics" is labelled Content topics in the row so it is
  not confused with the Topics tab (topic discovery).
- **Phone width (found while checking, older than this change).** At 320–390 px the page scrolled sideways: the
  Category filter's select took the width of its longest category name, and a collapsed item's buttons (Generate,
  Open draft, Delete) kept one line. The select is capped at the column width and the buttons wrap.
- **Docs.** DECISIONS D-159; user guide (Editorial calendar, the menu overview, content flows, Newsroom FAQ);
  `docs/news/SOURCES.md`, `docs/news/ML.md` (where the pages are).
- **Files.** `src/components/editorial/{CalendarViews,TabRow}.tsx`,
  `src/app/admin/(growth)/calendar/{page,pipeline/page,topics/page,results/page,settings/page}.tsx`,
  `src/app/admin/(growth)/{content/sources,content/topics,content/profiles,content/analytics,keywords,recommendations,content-audit,links}/page.tsx`,
  `src/app/admin/layout.tsx`, `src/lib/admin-menu.ts`, `src/components/editorial/TopicRankingCard.tsx`,
  `src/components/seo/{CalendarWritingPoller,CalendarItemCard}.tsx`, `src/lib/user-guide.ts`,
  `tests/{editorial-views,crew-jobs-admin}.test.ts`, `tests/admin-nav.test.tsx` (its AI & SEO sample page is now
  Backlinks).
- **Checks.** `tsc --noEmit` clean; eslint clean on the changed files; full vitest suite passes except
  `site-files.test.ts`, which fails locally whenever `SITE_CONFIG_DIR` is set (CI unsets it). Local `next dev` (PGlite,
  `SEO_AGENT_URL` set so the agent's pages render) + Playwright: every tab, the eight pages and every settings group
  and section at 1440/768/390/320 px: right tab current and in view, no page overflow, no page errors.
- **Known.** At 1440 px the second row is ~40 px wider than the column and scrolls (fits from ~1480 px).
- **Manual steps.** None.

## The lab's tools come from one list; a tool it lacks is a warning (D-158, 2026-12-04)

- **Why.** A Terraform calendar draft showed "Validation failed: the draft has 2 fact-check error(s)":
  `terraform version` and `terraform plan -help` exited 127 in the sandbox (`terraform: command not found`). The
  commands were right; the lab image had no terraform, and the writer had been told only "tools like …". This was
  also the first sign the lab now runs commands at all (after site #59).
- **What changed.** `seo-agent/app/data/lab_tools.toml` lists the lab's tools (version, URL per architecture, sha256).
  Dockerfile.lab installs from it with `app/execution/lab_tools.py` and refuses a download whose checksum does not
  match (kubectl and helm moved there; terraform 1.17.3 and OpenTofu 1.13.11 added; `CHECKPOINT_DISABLE=1`). CI's lab
  smoke test checks every listed tool and version. The writer is told exactly these commands and that the lab has no
  internet. In new_article_flow, exit 127 "X: command not found" and a lab pod that never answers are warnings
  ("Not verified: …"), not errors, and the run log names the missing tools.
- **Files.** `seo-agent/app/data/lab_tools.toml`, `seo-agent/app/execution/{lab_tools,lab}.py`,
  `seo-agent/app/flows/new_article.py`, `seo-agent/app/crews/editorial.py`, `seo-agent/Dockerfile.lab`,
  `seo-agent/tests/{test_lab_tools,test_drafting_and_lab}.py`, `scripts/changed-images.mjs`,
  `tests/changed-images.test.ts`, `.github/workflows/ci-moks-cms.yml`, `docs/seo/DECISIONS.md`.
- **Commands run.** `ruff check app tests`, `mypy app`: clean. `pytest` (full seo-agent suite with Postgres): 919
  passed, 4 skipped, 7 failed; the 7 are the LightGBM tests that cannot load `libomp` on the Mac (master too), none
  about the lab. `vitest run tests/changed-images.test.ts`: 5 passed. `lab_tools.py install` for amd64 and arm64 against the real downloads: all 8 checksums matched, each an
  ELF binary of the right architecture. The lab image build and its smoke test were not run locally (no Docker
  daemon); CI's image-lab job runs them.
- **Manual steps.** After merge: CI releases the lab image; deploy with `restart: crews` so the agent and run pods
  tell the writer about the new tools. The failed Terraform draft's two errors are false: clear them or generate it
  again.
- **To add a tool later.** One `[tools.<name>]` table in `lab_tools.toml` with the sha256 from the project's published
  checksums, then merge.

## Content topics: Retrain now works again (2026-12-04)

- **Why.** AI & SEO → Content topics → *Retrain now* and *Bootstrap labels with Claude* answered "This legacy news flow
  was removed…" (HTTP 410). #273 deleted `news_train_flow` with the per-story news flows, but the topic classifier it
  trains is still what news ingest's classify step serves (`desk.classify_and_novelty`). With no trained classifier,
  every cluster the keyword rules miss goes to the LLM fallback, and the page offered two buttons that always failed.
- **What changed.** `news_train_flow` is back as a thin flow over the unchanged `desk.train_models` (bootstrap labels
  booked to the run under the news budget, like ingest's fallback). It is manual and schedulable, with no built-in
  schedule (the old weekly row was deleted by migration 0054; add one under Flows → Schedules if wanted). The
  catalogue row comes from the agent's flow list on the next sync, so there is no migration. `train()` in
  `src/lib/news/agent.ts` starts it again. The Content topics description no longer says it retrains weekly.
- **Still 410 (not changed here).** Settings → style review and Profiles & playground (`styleReview`, `playground`,
  `saveAsDraft`): their flows drafted through the removed news desk crew.
- **Files.** `seo-agent/app/flows/{news,__init__}.py`, `seo-agent/app/metrics.py`,
  `seo-agent/tests/test_{news_flows,console,tools_api}.py`, `src/lib/news/agent.ts`, `src/lib/seo-agent/client.ts`,
  `src/lib/crewai/flows.ts`, `src/app/admin/(growth)/content/topics/page.tsx`, `tests/crewai-console-config.test.ts`,
  `docs/news/{ML,ARCHITECTURE}.md`.

## Lab verification says why it ran nothing (2026-12-04)

- **Why.** The owner asked why new_article_flow #20 (Terraform, calendar 2b603ff7) did not use the sandbox. The run
  only showed `verify_and_capture succeeded: enabled yes, blocks 0, verified 0`. The lab was on. The writer had the
  tagging instruction and marked nothing, which was correct: the only shell block was `terraform init/plan/apply`, and
  the lab image has no terraform and no internet access. Finding that out meant reading the writer's prompt and
  response in the database.
- **Also found (no code change here).** The SEO agent ran build fdac0961 (#283) from 12-03 11:26Z, without #287, #288
  or #290: every deploy since then said `restart: website`. Flow run pods run the agent's build, so #18 and #19 still
  got 401 from the lab after #287. Fixed on the cluster by a `restart: crews` deploy (agent on d9745a15 since 08:19Z),
  and in the deploy itself by jithendar.com #58: it also restarts whatever runs an older image than the registry has.
- **What changed.** `verify_and_capture` logs in words when nothing runs: the lab is off; the writer marked no command
  (with how many shell blocks the draft has, and what the lab can run); or the lab is on without
  `SEO_LAB_MANAGER_URL` (a warning; it was silent). The step detail gains `shell_blocks`.
- **Files.** `seo-agent/app/flows/new_article.py`, `seo-agent/tests/test_drafting_and_lab.py`.
- **Commands (local).** `pytest tests/test_drafting_and_lab.py`: 43 passed (3 new). Full seo-agent suite: 879 passed,
  22 skipped, 7 failed: the LightGBM tests that need `libomp`, which fail locally on master too. `ruff check`: clean.

## Editorial automation metrics, traces and dashboard (2026-12-04, D-157)

- **What changed.**
  - The web app exports `moks_editorial_*` metrics:
    - counters: state changes, the editorial tick, publishing holds, images in drafts, X requests, measured windows;
    - database gauges: items per state and the oldest wait per state, topics, pause and policy, discovery health, X
      endpoint answers and monthly requests, the topic model, outcomes.
  - The SEO agent exports `seo_editorial_*` counters: topics found per source, research checks, planned topics and
    feedback trainings.
  - An `editorial.tick` trace span.
  - Dashboard *MOKS-CMS – Editorial AI Automation* in mrjithendar/monitoring.
- **Files.**
  - Web: `src/lib/metrics.ts`, `src/lib/scheduler.ts`, `src/lib/editorial/{pipeline,publishing,images,x-api,feedback}.ts`.
  - Agent: `seo-agent/app/metrics.py`, `seo-agent/app/crews/research_gate.py`,
    `seo-agent/app/flows/editorial_{discovery,selection,feedback}.py`.
  - Tests: `tests/editorial-metrics.test.ts`, `seo-agent/tests/test_{research_gate,editorial_selection,editorial_feedback}.py`.
  - Docs: `docs/OBSERVABILITY.md`, `docs/seo/{DECISIONS,EDITORIAL_AUTOMATION}.md`.
- **Verification.**
  - `npx vitest run tests/editorial-metrics.test.ts`.
  - `cd seo-agent && uv run pytest tests/test_research_gate.py tests/test_editorial_selection.py tests/test_editorial_feedback.py`.
  - In mrjithendar/monitoring: `python3 scripts/format_dashboards.py && python3 scripts/check_dashboards.py && pytest tests`.

## Content export: one clock reading for finished and expiry times (2026-12-04)

- **Why.** CI run 47294051153 (PR #301) failed `test (1/4)` on `tests/content-export.test.ts` ("is built into the
  bucket … deleted after a day"): `expiresAt − finishedAt` was 86 399 999 ms, not one day. The completion step took
  `expiresAt` from its own `new Date()`, and `finish()` read the clock again for `finishedAt`; when the millisecond
  ticked between the two, the archive's kept day came out 1 ms short. A flake, not a regression from #301 (the rerun
  on the same commit passed).
- **What changed.** `buildArchive()` passes its one reading as `finishedAt`; `finish()` uses a given `finishedAt` and
  reads the clock only when none is passed (cancelled and failed exports, unchanged).
- **Files.** `src/lib/content-export/jobs.ts`.
- **Commands (local).** `vitest run tests/content-export.test.ts`: 12 passed, the failing test 5 more times in a row:
  passed; `eslint` on the changed file: clean; `tsc --noEmit`: pass. `next build` not run (worktree with symlinked
  node_modules; CI builds it).

## SEO feedback loop: calendar articles' outcomes and a topic model evaluated against the weights (2026-12-04, D-156)

- **What changed.**
  - Every published calendar article is measured in Search Console and GA4 over days 1–7, 1–28 and 29–56, beside the
    score its topic had at selection (migration 0071 `seo_topic_outcomes`). A window is recorded only once the synced
    data covers it.
  - New flow editorial_feedback_flow (SEO feedback) trains a logistic topic model on those outcomes. It is activated
    only when it ranks held-out articles better than the owner's weights (95 % interval above 0).
  - New calendar tab Results: predicted against measured, by source and category, rank correlation, topic models,
    and Measure and train now.
- **Files.**
  - Migration: `src/db/migrations/0071_editorial_feedback.sql`, rollback `src/db/rollback/0071_editorial_feedback.down.sql`.
  - Web: `src/lib/editorial/feedback.ts`, `src/lib/seo-intel/handlers.ts`, `src/lib/seo-agent/{internal-server,client}.ts`,
    `src/lib/crewai/flows.ts`.
  - UI: `src/app/admin/(growth)/calendar/results/page.tsx`, `src/app/api/admin/editorial/feedback/run/route.ts`,
    `src/components/editorial/{CalendarViews,TopicRankingCard}.tsx`.
  - Guide: `src/lib/user-guide{,-settings}.ts`.
  - Agent: `seo-agent/app/seo_ml/topics.py`, `seo-agent/app/flows/{editorial_feedback,__init__}.py`,
    `seo-agent/app/{webapp,metrics}.py`.
  - Tests: `tests/editorial-feedback.test.ts`, `tests/seo-intel-sync.test.ts`,
    `seo-agent/tests/{test_editorial_feedback,test_contract,test_console,test_tools_api}.py`.
  - Docs: `docs/seo/{DECISIONS,EDITORIAL_AUTOMATION,ML}.md`.
- **Verification.**
  - `npm run typecheck`, `npx eslint` on the changed files.
  - `npx vitest run tests/editorial-feedback.test.ts tests/seo-intel-sync.test.ts`.
  - `cd seo-agent && uv run pytest tests/test_editorial_feedback.py tests/test_contract.py && uv run mypy app && uv run ruff check app tests`.
- **Owner.** Add a schedule for SEO feedback (CrewAI → Schedules) if wanted. Switch on Score with the trained topic
  model only after a model is active.

## Calendar views: automation overview, pipeline board and topic discovery history (2026-12-04, D-155)

- **What changed.**
  - Editorial calendar now has three tabs: Calendar, Pipeline and Topics.
  - Pipeline shows the automation overview (last 7 or 30 days: discovery, selection, articles, images, scheduled,
    published, failures) and every item grouped by where it is, each with its run, images, score and recent history.
    Actions: Generate again, Retry images, Cancel, Preview / edit.
  - Topics shows the discovery runs and every topic by status, with Select, Reject and Restore.
- **Files.**
  - Library: `src/lib/editorial/overview.ts`, `src/lib/editorial/discovery.ts` (explanation on candidates).
  - API: `src/app/api/admin/editorial/items/[id]/route.ts`.
  - Pages: `src/app/admin/(growth)/calendar/{page.tsx,pipeline/page.tsx,topics/page.tsx}`.
  - Components: `src/components/editorial/{CalendarViews,AutomationOverview}.tsx`.
  - Guide: `src/lib/user-guide.ts`.
  - Tests: `tests/editorial-views.test.ts`.
- **Verification.**
  - `npm run typecheck`, `npx eslint` on the changed files.
  - `npx vitest run tests/editorial-views.test.ts tests/user-guide.test.ts tests/editorial-*.test.ts`.

## Settings in eleven categories; Integrations is the one home of every connection (2026-12-04, D-154)

- **What changed.**
  - Settings has the owner's eleven categories: General & appearance, Content & publishing, Editorial calendar,
    Integrations, AI & SEO, Users & access, Email & notifications, Media & storage, Payments & bookings, Python practice,
    System & operations. Headings per category (`SETTINGS_SUBGROUPS`); old category addresses redirect.
  - Every credential form is a section of Integrations (sign-in apps, Turnstile, email delivery, R2/S3, Cloudflare,
    Stream/Mux/Bunny, Razorpay, Cal.com, X API, LiteLLM, MOKS RAG, embeddings, SEO agent, GitHub repository). A test
    fails if a secret field or a password input appears anywhere else.
  - Integrations → All integrations: a directory of 32 integrations (27 usable, 5 listed as Not available) with
    states from the existing checks, last success, last check, webhook, used-by, credential location, access, docs,
    Configure/Set up and Test connection (new `POST /api/admin/integrations/test`; the D-149 route stays).
    Each integration's section starts with its card; each category that uses integrations starts with "Connections
    used here" (replaces Editorial calendar's Service status panel).
  - Splits with the same storage: runtime groups `cloudflare`/`cloudflare-purge`, `video-destinations`/
    `cloudflare-stream`/`mux`/`bunny-stream`, `rag-connection`/`rag`; SEO tabs Data sources → Google properties
    (`search-console`, now editable without the agent), DataForSEO, X topic spikes, Data sync; Content & links → Topics
    & keywords, Internal links & submission; the agent's embeddings card → Integrations.
  - New read-only sections: Content types & defaults, Comments & moderation, Titles & meta templates, History,
    Sign-in & registration, Sender & notifications.
  - Fixed: Hybrid RAG's test search lost its query; messages and the guide named old places (updated throughout,
    agent log messages included).
  - Migration mapping of every section: docs/SETTINGS.md section 4.
- **Files.**
  - Registry and stores: `src/lib/settings-areas.ts`, `src/lib/runtime-settings.ts`,
    `src/lib/seo-intel/settings-meta.ts`.
  - Integrations: `src/lib/integration-catalogue.ts`, `src/lib/integration-health.ts`, `src/lib/editorial/integrations.ts`
    (shared test store), `src/app/api/admin/integrations/test/route.ts`, `src/components/admin/IntegrationDirectory.tsx`,
    `src/app/admin/settings/sections/integration-directory.tsx`.
  - Sections: `src/app/admin/settings/sections/{index.ts,overviews.tsx,search-console.tsx,dataforseo.tsx,rag.tsx}`,
    `src/app/admin/(growth)/automation/sections/{index.ts,seo-x-topic-spikes.tsx,seo-topics.tsx,embeddings.tsx,
    seo-data.tsx,ml.tsx}`, `src/components/seo/merged/SeoIntegrations.tsx` (split in three),
    `src/app/admin/settings/[category]/page.tsx`; `src/components/editorial/EditorialIntegrations.tsx` removed.
  - Text: messages and links in about 40 files (`src`, `seo-agent/app` log and flow descriptions); guide
    `src/lib/user-guide.ts`, `src/components/guide/GuideBrowser.tsx`; icon `plug`.
  - Docs: `docs/SETTINGS.md`, `docs/seo/DECISIONS.md` (D-154).
  - Tests: new `tests/integrations-directory.test.tsx`; updated settings-area, editorial-settings, seo-settings-ui,
    settings-reorg, runtime-settings-pages, admin-nav, seo-intel-ui, x-topics.
- **Commands (local, Node 26).**
  - `tsc --noEmit`: clean. `eslint .`: 0 errors (6 warnings, all in lines this change does not touch).
  - `vitest run` (rebased on #298): 2071 passed, 1 skipped; `site-files` fails only with `SITE_CONFIG_DIR` set (known)
    and passes without it. Before the rebase one `content-export` timing assertion failed once and passed on rerun.
  - Rebased on #296–#298: Topic ranking is under Editorial planning; Research checks and Images in drafts under
    Article generation.
  - Browser: PGlite seed + `next dev` + Playwright, 29 Settings pages × 6 widths (1440 to 320): no horizontal overflow,
    no error page, every page 200.
  - SEO agent: only message strings changed (`py_compile` clean; the flow catalogue descriptions still match the web
    app's); pytest not run locally.
- **Manual steps.** None: no migration, no value changes. The SEO agent image is rebuilt on merge because its message
  strings changed.

## Images in the editorial pipeline: article images and infographics in calendar drafts (2026-12-04, D-153)

- **What changed.**
  - Besides the cover, a calendar draft gets the owner's number of article images (from a section's own text, 3:2)
    and infographics (Visual crew draft, drawn by the site), placed at the end of their sections in the draft.
  - The pipeline waits for them, then validates every image with the publishing checks. A failed one is noted but
    never blocks; only a missing cover does.
  - New section Settings → Editorial calendar → Images in drafts.
- **Files.**
  - Library: `src/lib/editorial/{images,pipeline}.ts`.
  - API: `src/app/api/admin/editorial/images/route.ts`.
  - Settings UI: `src/app/admin/settings/sections/draft-images.tsx`, `src/components/editorial/DraftImagesCard.tsx`,
    `src/lib/settings-areas.ts`.
  - Guide: `src/lib/user-guide{,-settings}.ts`.
  - Tests: `tests/editorial-images.test.ts`.
- **Manual steps.** Set the numbers in Images in drafts if wanted (both empty = none).

## Research gate before writing, claim tagging, keyword checks, clean slug (2026-12-04, D-152)

- **What changed.**
  - The Editorial crew's research must read enough independent sources before the writer starts (the owner's
    minimums; news always needs at least one). Otherwise nothing is written and the calendar shows Research failed
    with the reason.
  - Claims are tagged confirmed, reported or unconfirmed, and the writer presents them that way.
  - Planned-keyword warnings in the validator.
  - Clean slug at handoff.
  - Settings → Editorial calendar → Research checks.
- **Files.**
  - Web library: `src/lib/editorial/research.ts`, `src/lib/seo-agent/callbacks.ts`, `src/lib/seo-intel/handoff.ts`.
  - Settings UI: `src/app/admin/settings/sections/research-checks.tsx`,
    `src/components/editorial/ResearchChecksCard.tsx`, `src/lib/settings-areas.ts`.
  - API: `src/app/api/admin/editorial/research/route.ts`.
  - Guide: `src/lib/user-guide{,-settings}.ts`.
  - SEO agent: `app/crews/research_gate.py`, `app/crews/editorial.py`, `app/flows/new_article.py`.
  - Tests: `tests/editorial-research.test.ts`; agent `tests/test_research_gate.py`.
- **Commands (local, rebased on 75630a99).**
  - `vitest run`: 2055 passed. 1 failed: `site-files`, known local-only with `SITE_CONFIG_DIR`.
  - `tsc` and `eslint` on the changed files: clean.
  - seo-agent `pytest` with Postgres: 888 passed. 7 failed: the known LightGBM tests.
  - `ruff` and `mypy app`: clean.
- **Manual steps.**
  1. Deploy jithendar.com with restart=crews after the release.
  2. Set source minimums if wanted.

## Topic ranking and selection: weighted factors, Editorial planning crew, calendar entries with a plan (2026-12-04, D-151)

- **What changed.**
  - Discovered topics are scored with the owner's weights over 12 factors (or an evaluated topic model), and each
    score is explained.
  - Topics are selected by the owner's minimum score and cap, or picked by a person. Repeats and already-covered
    topics are rejected with the reason.
  - New code crew `planning` (Editorial planner) plans each selected topic.
  - New flow `editorial_selection_flow` turns each plan into a calendar entry with keywords, intent, outline, gap,
    opportunity, sources and a proposed slot (categories spread optionally).
  - New section Settings → Editorial calendar → Topic ranking, with the ranked list and Select / Reject / Restore.
  - The calendar card shows the topic's score and plan.
  - DataForSEO lookups for topics are optional.
- **Files.**
  - Migration: `src/db/migrations/0070_editorial_ranking.sql` (+ rollback).
  - Ranking code: `src/lib/editorial/{ranking-policy,ranking-score,ranking}.ts`.
  - Changed library code: `src/lib/editorial/{pipeline,slots,discovery}.ts`, `src/lib/seo-intel/{calendar,dataforseo}.ts`,
    `src/lib/seo-agent/{internal-server,client,skills}.ts`, `src/lib/crewai/flows.ts`.
  - API: `src/app/api/admin/editorial/{ranking/settings,ranking/score,topics/[id],selection/run}/route.ts`.
  - Settings UI: `src/app/admin/settings/sections/topic-ranking.tsx`,
    `src/components/editorial/TopicRankingCard.tsx`, `src/lib/settings-areas.ts`.
  - Calendar page: `src/app/admin/(growth)/calendar/page.tsx`.
  - Guide: `src/lib/user-guide{,-settings}.ts`.
  - SEO agent: `app/crews/planning.py`, `app/flows/editorial_selection.py`, `app/flows/editorial_discovery.py`,
    `app/crews/{config,editorial}.py`, `app/flows/{__init__,base}.py`, `app/main.py`, `app/webapp.py`,
    `app/metrics.py`.
  - Tests: `tests/editorial-ranking.test.ts`; agent `tests/test_editorial_selection.py`, `test_editorial_discovery.py`,
    `test_skills.py`, `test_contract.py`, `test_tools_api.py`.
- **Also fixed.** master's seo-agent CI since #295: `test_console.py` (Postgres-only, skipped locally until now)
  compares the default schedules with CRON_FLOWS. The discovery and selection flows have no default schedule by
  design, so they are left out of that comparison.
- **Commands (local, rebased on f1f196c9).**
  - `vitest run`: 2051 passed. 1 failed: `site-files`, known local-only with `SITE_CONFIG_DIR`.
  - `tsc`: pass.
  - seo-agent `pytest` with `SEO_AGENT_TEST_DATABASE_URL` (local Postgres + pgvector): 883 passed. 7 failed: the
    known LightGBM tests (no `libomp` here).
  - `ruff` and `mypy app`: clean.
- **Manual steps.**
  1. After the release, deploy jithendar.com with restart=crews.
  2. Set weights and, if wanted, a minimum score in Settings → Editorial calendar → Topic ranking, then press Score
     now.
  3. Select topics, or set the minimum score and "select after discovery".
  4. The new crew is a code default: run crewconfig Write to Git so jithendar.com's crewconfig/ includes it (see
     crewconfig code-default drift).
## Topic discovery: X capability probe, trends and searches, news, Search Console, merged topics (2026-12-04, D-150)

- **What changed.**
  - A new agent flow, `editorial_discovery_flow`, gathers topics from:
    - X trends for configured places;
    - X searches (post counts for growth, recent posts for engagement), only on endpoints the last capability check
      found open;
    - the content sources' stories (fetched in the same run);
    - Search Console gaps and content ideas.
  - It merges the same story by meaning, checks site coverage, and stores topic candidates with their measurements.
  - The X capability probe records which endpoints this account may call: Check X access, or the Service status Test.
  - Spam and quality filters apply to X posts.
  - Trend snapshots keep the history.
  - X topic spikes' monthly cap now covers all X requests.
  - New section Settings → Editorial calendar → Topic discovery, with Run now and the last runs.
- **Files.**
  - Migration: `src/db/migrations/0069_editorial_discovery.sql` (+ rollback).
  - Discovery code: `src/lib/editorial/{discovery-policy,discovery,x-api}.ts`; `src/lib/editorial/integrations.ts`
    (X Test = probe); `src/lib/seo-intel/x-topics.ts` (shared cap).
  - Wiring: `src/lib/seo-agent/{internal-server,client}.ts`, `src/lib/crewai/flows.ts`.
  - API: `src/app/api/admin/editorial/discovery/{settings,x-capabilities,run}/route.ts`.
  - Settings UI: `src/app/admin/settings/sections/topic-discovery.tsx`,
    `src/components/editorial/TopicDiscoveryCard.tsx`, `src/lib/settings-areas.ts`.
  - Guide: `src/lib/user-guide{,-settings}.ts`.
  - SEO agent: `app/flows/editorial_discovery.py`, `app/flows/__init__.py`, `app/webapp.py`, `app/metrics.py`.
  - Tests: `tests/editorial-discovery.test.ts`; agent `tests/test_editorial_discovery.py`, `test_contract.py`,
    `test_tools_api.py`.
- **Commands (local, rebased on 7f47cc1f).**
  - `vitest run`: 2041 passed. Failures: `site-files` (known local-only with `SITE_CONFIG_DIR`), and the migration 0011
    rollback test, now fixed (rolls back 0069 first; 24 passed).
  - `tsc` and `eslint` on the changed files: clean.
  - seo-agent:
    - `pytest`: 853 passed. 7 failed: the known LightGBM tests (no `libomp` on this Mac).
    - The 4 registry/contract tests this PR touches now pass, and `test_editorial_discovery.py` passes 6 tests.
    - `ruff` and `mypy app`: clean.
- **Manual steps.**
  1. After the release and a jithendar.com deploy with restart=crews, open Settings → Editorial calendar → Topic
     discovery.
  2. Press Check X access (four X requests).
  3. Add places and searches, switch discovery on, and Run now.
  4. Add a schedule in AI & SEO → Schedules (flow Topic discovery) if wanted.
  5. Nothing reaches the calendar until topic ranking (next PR).

## Every AI & SEO setting in Settings → Editorial calendar, with service status (2026-12-04, D-149)

- **What changed.**
  - The AI & models, SEO agent, Assistants, Search & SEO and Content & publishing categories, plus Hybrid RAG and X
    API, are one category, Editorial calendar, under the brief's nine headings (drawn in the Settings navigation).
  - Old category addresses redirect with their query, and `/admin/calendar/settings` opens the category.
  - Every in-app link and breadcrumb names the new place.
  - A Service status panel at the top shows LiteLLM, the SEO agent, X, GSC, GA4, DataForSEO, Hybrid RAG and Reddit:
    state, last worked, last test, and Test.
- **Files.**
  - Settings registry and pages: `src/lib/settings-areas.ts`, `src/app/admin/settings/[category]/page.tsx`,
    `src/components/admin/SettingsHub.tsx`, `src/app/admin/(growth)/calendar/settings/page.tsx`.
  - Service status: `src/lib/editorial/integrations.ts`, `src/components/editorial/EditorialIntegrations.tsx`,
    `src/app/api/admin/editorial/integrations/test/route.ts`.
  - Links and breadcrumbs in about 60 files: `src/**` and `seo-agent/app/mcp/admin.py`.
  - Guide: `src/lib/user-guide.ts`, `src/lib/user-guide-settings.ts`, `src/components/guide/GuideBrowser.tsx`.
  - Docs: `docs/SETTINGS.md`, `docs/ADMIN_MENU.md`, and path mentions in `docs/**`.
  - Tests: `tests/editorial-settings.test.ts` (new); `tests/settings-area`, `seo-settings-ui` and `admin-nav` updated.
- **Manual steps.** None. Bookmarks to the old categories redirect.

## One-click featured image, article image and infographic, with stages, metrics and one trace per job (2026-12-04, D-147)

- **What changed.** Featured image: one click (✨ Generate featured image), 16:9, title + summary + topics. Editor
  toolbar: one **✨ AI image** → Article image (one click, 3:2, the section at the cursor, inserted where the cursor was)
  or Infographic (drafts at once). A status card with real stages, elapsed time, Cancel / Try again / Regenerate /
  Dismiss and approval. Removed from the editor: the Generate image and video dialogs, the separate generate buttons
  and Plan images. Job types and stages on every job; structured job log lines; `moks_media_*` metrics; the agent
  continues the kickoff's trace in the run's pod.
- **Files.** `src/lib/media-gen/{job-types,job-log}.ts` (new), `simple.ts`, `plan.ts`, `jobs.ts`, `service.ts`,
  `litellm.ts`, `options.ts`; `src/lib/{metrics,tracing-config}.ts`, `src/lib/seo-agent/client.ts`,
  `src/lib/infographics/{jobs,service}.ts`; `src/components/admin/media-gen/{MediaJobCard,generate-options}.tsx|ts` (new),
  `CoverImagePicker.tsx`, `editor/BlockEditor.tsx`, `GenerateInfographicDialog.tsx`; route
  `api/admin/media-gen/outputs/[id]/used`; seo-agent `app/{tracing,runs,main}.py`; tests `tests/image-plans.test.ts`,
  `tests/tracing-config.test.ts`, `seo-agent/tests/test_observability.py`.
- **Elsewhere.** mrjithendar/monitoring: dashboard `jithendar-com-ai-media`. k8s-deployments: alerts `moks-cms-media`.
- **After deploy.** Both images (website and crews) change; no migration.
## Editorial automation core: publishing policy, emergency pause, pipeline states, limits (2026-12-04, D-148)

- **Why.** The owner's brief for an AI-driven editorial calendar asks for automatic publishing only under a policy the
  admin chooses. Since #273 every dated item scheduled itself after its draft landed, before its cover existed.
- **What changed.**
  - Setting `editorial_automation` with its section, Settings → Editorial calendar → Publishing and scheduling.
  - API: `PUT /api/admin/editorial/settings` and `POST /api/admin/editorial/pause`.
  - Pipeline states and history (migration `0068_editorial_automation.sql`).
  - The worker's editorial tick: images → checks → policy, with slots under the admin's limits in the site's time
    zone, and news first.
  - The publish tick: per-post isolation, pause, re-check, backoff, `publish_failed`.
  - The calendar: a banner with the policy and Pause / Resume, a pipeline pill and note per item, and a Settings link.
  - The news flow no longer sends a publish delay.
  - Fixed: Improve feedback over 2,000 characters, and a draft stuck "writing" when kickoff fails.
- **Files.**
  - Pipeline core: `src/lib/editorial/{policy,settings,pipeline,publishing,slots,zoned}.ts`,
    `src/db/migrations/0068_editorial_automation.sql` (+ rollback).
  - API: `src/app/api/admin/editorial/{settings,pause}/route.ts`.
  - Settings UI: `src/app/admin/settings/sections/editorial-publishing.tsx`,
    `src/components/editorial/{EditorialPublishingCard,AutomationBanner,PauseAutomationButton}.tsx`,
    `src/lib/settings-areas.ts`, `src/app/admin/settings/sections/index.ts`, `src/components/guide/GuideBrowser.tsx`.
  - Calendar UI: `src/app/admin/(growth)/calendar/page.tsx`, `src/components/seo/CalendarItemCard.tsx`,
    `src/app/api/admin/seo/calendar/[id]/route.ts`.
  - Calendar and publishing code: `src/lib/posts.ts`, `src/lib/scheduler.ts`, `src/lib/seo-intel/{calendar,calendar-schedule,handoff}.ts`.
  - Agent callbacks and orchestration: `src/lib/seo-agent/{orchestrate,callbacks}.ts`, `src/lib/news/callbacks.ts`.
  - SEO agent: `seo-agent/app/flows/news.py`.
  - Guide: `src/lib/user-guide.ts`, `src/lib/user-guide-settings.ts`.
  - Docs: `docs/seo/DECISIONS.md`, `docs/seo/EDITORIAL_AUTOMATION.md`, `AGENTS.md` (rule 10).
  - Tests: `tests/editorial-automation.test.ts` (new), `tests/unified-news-calendar.test.ts`,
    `tests/seo-intel-cms.test.ts`, `tests/post-atomicity.test.ts`, `seo-agent/tests/test_news_flows.py`.
- **Commands (local).**
  - Full `vitest run` before rebasing (on abc9a015): 2022 passed. 2 failed:
    - `site-files` is a known local-only failure with `SITE_CONFIG_DIR` set; it passes without it.
    - The migration 0011 rollback test was fixed by rolling back 0068 first.
  - After rebasing on 2b51555e: `tsc --noEmit` passes, and 14 affected files have 226 tests passing.
  - `eslint` on the 33 changed TS files: clean.
  - seo-agent: `pytest tests/test_news_flows.py tests/test_content_jobs.py tests/test_contract.py` (30 passed),
    `ruff` and `mypy` on `flows/news.py`: clean.
  - `next build` was not run (worktree with linked packages; CI builds it).
- **Manual steps.**
  1. After the release, choose a publishing policy in Settings → Editorial calendar. Until then nothing publishes by
     itself. This is a change from #273, which published every dated item.
  2. Set limits and times if wanted.
  3. The news flow change needs the runner image deployed (jithendar.com deploy, restart=crews). The web app ignores the
     old delay either way.

## Startup warm-up no longer blocks health probes (2026-12-04)

- **Why.** jithendar.com's deploy run 47258390194 failed its smoke test: one of the two site pods (worker-3) was in
  CrashLoopBackOff, killed by its liveness probe (exit 143) after every start. `warmCaches()` compiled every published
  body in a plain `for … await`; MDX compiling is CPU work chained on promises only, so the server read no socket
  until the last body was done. On Contabo that took 45–60 s per pod, `/api/health` timed out the whole time, and the
  liveness probe (3 × 20 s) killed the container just as the warm-up finished (03:40:12, caches warmed at 03:40:11.9).
  The pod on worker-1 (46 s) survived; the smoke test's port-forward picked the other one.
- **What changed.** `compileBodies()` in `src/lib/warm.ts` gives the event loop a turn (`setImmediate`) after each
  body. Measured locally on jithendar.com's 101 bodies: longest event-loop stall 5312 ms before (the whole warm-up),
  404 ms after (the largest single body); total time about the same. Probes and timeouts are unchanged.
- **Files.** `src/lib/warm.ts`, `tests/page-cache.test.ts`.
- **Commands (local, on master 8076874).** `vitest run tests/page-cache.test.ts`: 48 passed (the new test fails with
  the yield removed); `eslint` on the changed files: clean; `tsc --noEmit`: pass. `next build` not run (worktree with
  linked packages; CI builds).
- **Manual steps.** After the image is pushed, re-run jithendar.com's "deploy to kubernetes" (restart: website) so both
  pods start on it; the worker-3 pod keeps crash-looping on the current image until then.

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

## Generate is one prompt box again, 16:9, as the covers of November (2026-12-04, D-146)

- **Why.** The owner was not satisfied with recent images and wanted no bunch of options. Same model as in November;
  the difference was the prompt (section headings and a labelled look since 12-01) and the 3:2 size.
- **What changed.** The editors' Generate dialog is one prompt box (title + summary + plain style line, as before D-112)
  and Generate; one 16:9 image, as written, no preset or review. The automatic cover of a calendar draft sends the same.
  Gemini aliases get LiteLLM's exact 16:9 size (1376x768). The Featured image panel no longer offers an infographic
  cover. Media → Generate keeps every option.
- **Files.** `src/lib/media-gen/simple.ts` (new), `GenerateImageDialog.tsx`, `CoverImagePicker.tsx`,
  `src/lib/media-gen/capabilities.ts`, `src/lib/seo-intel/handoff.ts`; tests in `tests/image-plans.test.ts`,
  `tests/infographics.test.ts`, `tests/unified-news-calendar.test.ts`; docs MEDIA_GENERATION, user guide.

## Extra documentation sites, and a warning for every refused one (2026-12-04, D-145)

- **What changed.** The documentation allowlist setting now adds hosts to the built-in list ("Extra documentation sites
  agents may read"), and the web app's fetcher allows the hosts saved there (`src/lib/seo-agent/docs-hosts.ts`, asks
  the agent at most every 30 s). Before, a saved host replaced the list and the web refused it anyway (settings review
  F2). new_article_flow adds one warning per refused documentation site to the draft and logs it, even when other pages
  were fetched (run #17 wrote a vLLM article with no vLLM source and no warning). A temporary fetch failure (timeout,
  429, 5xx) is tried again instead of being kept for the run.
- **Files.** Agent: `seo-agent/app/config.py` (`docs_extra_hosts`, `docs_allowlist` property),
  `admin_settings/groups/agent_limits.py`, `tools/__init__.py`, `flows/new_article.py`; tests `test_admin_settings.py`,
  `test_drafting_and_lab.py`, `test_flows.py`. Web: `src/lib/seo-agent/{config,callbacks,docs-hosts}.ts`,
  `src/lib/news/callbacks.ts`, `src/lib/user-guide.ts`, `tests/docs-hosts.test.ts`. Docs: CREWS, SETTINGS, settings/
  {seo-agent,environment,admin-ui}, D-145.
- **Commands (local, on master 1366961 with #287).** seo-agent: full suite 846 passed, 21 skipped, 7 failed (the LightGBM
  tests: `libomp` is missing on this Mac, a known local-only failure); `ruff check app tests`: pass. Web (Node 26):
  `vitest run tests/docs-hosts.test.ts tests/agent-settings.test.ts tests/user-guide.test.ts tests/news-desk.test.ts
  tests/seo-v4-agent.test.ts`: 74 passed; `tsc --noEmit`: pass; eslint on the changed files: pass. Full vitest suite and
  `next build`: not run locally (CI runs them).
- **Open issues / next.** Add docs.vllm.ai (or any site) under Settings → Agent limits once this is released, then
  regenerate the vLLM draft. The two built-in lists are still copies kept equal by a test.
- **Manual steps.** None.

## Lab verification from flow-run pods (2026-12-04, D-144)

- **What changed.** new_article_flow's lab verification never ran: the flow-run pod has no agent token (401), and
  `/internal/lab/run` refused every body anyway (422, its model was defined inside `create_app`). The pod now sends a
  token derived from the callback token (`lab_run_token`, accepted only by the lab endpoint), the body model is at
  module level, and a lab that cannot run adds one note to the draft instead of a flag per command with HTTP text.
- **Files.** `seo-agent/app/execution/lab.py` (`lab_run_token`, `LabUnavailable`, `LabCommandRefused`),
  `seo-agent/app/main.py` (`lab_auth`, `LabRunBody` moved), `seo-agent/app/flows/new_article.py`
  (`verify_and_capture`, `_call_lab_manager`), `seo-agent/tests/test_drafting_and_lab.py`, `.env.example`, D-144.
- **Commands (local, Python 3.13).** `pytest tests/test_drafting_and_lab.py`: 38 passed (11 new cases, one of them through
  the real FastAPI app with run-pod settings). Full seo-agent suite: 839 passed, 22 skipped, 7 failed (the LightGBM
  tests: `libomp` is missing on this Mac, a known local-only failure). `ruff check app tests`: pass. SQL tests not run (no test database).
- **Open issues / next.** Not yet seen working on the cluster: the next new article whose draft tags `verify=` commands
  shows it (run log "Lab verification: …"). Lab callbacks are kept in the seo-agent's memory, so it must stay at one
  replica (it is).
- **Manual steps.** None (no new Secret or setting).

## Image plans, drawn architecture diagrams, page jobs and AI labels (2026-12-03, D-143)

- **Why.** Owner brief "Complete image generation review & implementation". The review (docs/MEDIA_GENERATION.md,
  "Review 2026-12-03") found the LiteLLM-only pipeline, Visual crew jobs, review, storage and drawn infographics already
  in place; the gaps were content-aware suggestions, exact technical diagrams, page jobs, telling readers which images
  are AI-made, news images that must not pass for photographs, and metrics.
- **What changed.** 🧭 **Plan images** in the post and page editors (`src/lib/media-gen/plan.ts`, pure, no model):
  suggestions per section with the reason, the skipped sections with theirs, each made in the usual dialog and inserted
  at the end of its section. Infographic layout **Architecture or flow** (stages of named components joined by arrows,
  `checkNames` drops components the article does not name). Jobs for **static pages** (`page_slug`, the crew reads the
  page's text). Purpose **News illustration** (editorial; photographic looks refused). `media.ai_generated` (migration
  `0067_media_ai_generated.sql`, backfilled) and an **“AI-generated” label** on inline images and listing cards
  (Settings → AI & models → AI image labels, `MEDIA_AI_LABEL_OFF`). **Metrics**: `jithendar_media_backend_*` per pod,
  `jithendar_media_job*` / `jithendar_media_ai_generated_*` from the database (docs/OBSERVABILITY.md).
- **Files.** `src/lib/media-gen/{plan,labels}.ts` (new), `jobs.ts`, `callbacks.ts`, `catalog.ts`, `litellm.ts`,
  `service.ts`; `src/lib/infographics/{spec,draft,render}`; `src/components/admin/media-gen/ImagePlanDialog.tsx` (new),
  `editor/BlockEditor.tsx`, `GenerateImageDialog.tsx`, `GenerateInfographicDialog.tsx`, `media-gen/GenerationForm.tsx`;
  `ContentImage.tsx`, `CoverImage.tsx`, `src/lib/content/{db-source,index,load}.ts`, `src/lib/media.ts`,
  `src/lib/metrics.ts`, `src/lib/news/callbacks.ts`, settings (`runtime-settings.ts`, `settings-areas.ts`); tests in
  `tests/image-plans.test.ts`.
- **No agent change.** The crew reads layouts and purposes from the job, so the new layout and purpose need no crew or
  crewconfig change. Migration 0067 runs on deploy (both images unchanged otherwise).


## Live SEO and readability analysis in the post editor (2026-12-03, owner plan P14, D-134)

- **What changed.** (1) The content audit's checks are now pure rule functions in `src/lib/seo-intel/article-rules.ts`
  (no server-only imports), run by the post-publish audit (`audit-article.ts`, unchanged output: tested against a
  frozen copy of the old code) and by the editor. (2) The post editor has a **SEO & readability** panel: an optional
  **focus keyphrase** (new column `post.focus_keyphrase`, migration 0057; checked in the title, SEO title, meta
  description, slug, first paragraph and a subheading; no density) and a live checklist: the audit's own checks (title
  and description length, one H1, heading order, alt text, internal links, cover image), external links, and
  readability on the prose only (sentences over 20 words, paragraphs over 150 words, 300 words without a subheading,
  passive voice share, Flesch reading ease). Debounced 500 ms and run in an idle callback; the module loads lazily.
  (3) **Publish / Schedule** open a pre-publish checklist dialog; it only warns (*Publish anyway* always proceeds) and
  replaces the browser confirm before scheduling. Update on a published post is unchanged.
- **Files.** New: `src/lib/seo-intel/{article-rules,prose,live-analysis}.ts`,
  `src/components/admin/editor/{SeoAnalysis.tsx,useLiveAnalysis.ts}`, `src/db/migrations/0057_post_focus_keyphrase.sql`,
  `src/db/rollback/0057_post_focus_keyphrase.down.sql`, `docs/seo/LIVE_ANALYSIS.md`,
  `tests/live-seo-analysis.test.ts`, `tests/live-seo-analysis-ui.test.tsx`,
  `tests/fixtures/audit/audit-article-before-d134.ts`. Changed: `src/lib/seo-intel/audit-article.ts`,
  `src/app/admin/posts/PostEditor.tsx`, `src/db/schema.ts`, `src/lib/{posts,post-form}.ts`,
  `src/lib/seo/field-limits.ts`, `src/app/api/v1/_lib.ts`, `src/lib/user-guide.ts` (guide + FAQ). Docs: EDITOR,
  seo/ARCHITECTURE, seo/LIVE_ANALYSIS, D-134.
- **Commands (local, Node 26).** `vitest run --maxWorkers=2` (full suite, after rebasing on master 9dc2dc4): 170 files
  passed, 1 skipped; 1899 tests passed, 1 skipped. New: `tests/live-seo-analysis.test.ts` (19) and
  `tests/live-seo-analysis-ui.test.tsx` (6). `npm run typecheck`: pass. `npm run lint`: 0 errors (6 existing warnings in
  `src/lib/reports/`). `npm run build`: not run locally (CI builds the image).
- **Open issues / next.** The page editor has no panel (the plan names the post editor). The server audit could show
  the editor rules as unscored notes later.
- **Manual steps.** None. Migration 0057 is additive (nullable column) and runs on deploy.

## Infographic drafts run on the Visual crew (2026-12-03, D-142)

- **Why.** "Draft from the text" failed with "Request failed (502)": the web app's call stopped at its 1,200 output
  tokens mid-JSON. The owner asked for it to use the crew image generator.
- **What changed.** With the SEO agent, a draft is a job of kind `infographic` (migration
  `0066_media_job_infographic.sql`) run by image_generation_flow: the Visual crew's new Infographic writing agent drafts
  the words, the web app checks every figure against the article and keeps the draft on the job, and the dialog follows
  the job (progress, Cancel). No image model: the site still draws it (D-141). Without the agent the direct call drafts
  it with 4,000 output tokens and answers 422 (not 502) when nothing usable came back.
- **Files.** `src/lib/infographics/jobs.ts` (new), `draft.ts`, `src/lib/media-gen/{jobs,callbacks,options}.ts`,
  `GenerateInfographicDialog.tsx`, `seo-agent/app/crews/visual.py`, `seo-agent/app/flows/media.py`, tests in
  `tests/infographics.test.ts` and `seo-agent/tests/test_media_flow.py`.
- **After deploy.** The crewconfig files (jithendar.com `crewconfig/`) learn the new agent at the next *Write to Git*.

## Content export and import: Markdown or JSON, drafts only (2026-12-03, owner plan P18, D-138)

- **What changed.** New admin page **Tools → Export & import** (`/admin/export`). **Export:** choose collections
  (Articles, News, Projects, Pages), post statuses, a date range (editorial days) and Markdown or JSON; the zip holds one
  file per post and page with every field (front matter derived from the `post`/`page` columns, less a listed few and
  anything secret- or person-named), `categories.json`, `tags.json`, `authors.json` (public profile only),
  `redirects.json` (with the 410 `gone` flag, never `createdBy`) and `media/manifest.json` (URLs), under a versioned
  `manifest.json` (`moks-cms-content-export` v1, docs/CONTENT_EXPORT.md). Without media files it streams straight to
  the browser; **with media files** it is a background job (kind `content_export`, own 15 s loop) writing to the media
  bucket under `jithendar/www/tmp/exports/`, with progress and Stop, a presigned Download link valid 15 minutes per
  click, and the archive deleted after 24 hours. The option is disabled with a message without media storage.
  **Import:** the same zip (≤10 MB); every post becomes a new draft (no publication date; taken slugs get `-imported`,
  reported), pages go to the trash (they have no draft state), missing categories are created from `categories.json`,
  no account is created (unknown bylines → the importing admin), redirects and media files are not imported; per-file
  report. Admin only (demo accounts read-only); audited `content.export`, `.request`, `.cancel`, `.download`,
  `content.import`, `page.import`.
- **Files.** New: `src/lib/content-export/{format,export,jobs,import}.ts`, `src/app/admin/export/{page,actions,ExportForm,ExportActivity,ImportForm}.tsx`,
  `src/app/api/admin/content-export/{route,[id]/route,[id]/download/route}.ts`, migration
  `0065_content_export.sql` (+ rollback), `docs/CONTENT_EXPORT.md`, `tests/content-export.test.ts`. Changed:
  `src/db/schema.ts` (`contentExport`), `src/lib/posts.ts` (`createPost` takes `authorId` for an admin),
  `src/lib/storage.ts` (`presignGet` disposition), `src/lib/scheduler.ts` (export loop), `src/lib/backup/catalog.ts`
  (table excluded from backups), `src/lib/privacy/inventory.ts` + `docs/PRIVACY.md` (`content_export.requested_by_id`
  anonymised), `src/lib/{audit,audit-query,admin-menu,user-guide}.ts`, `src/app/admin/layout.tsx`,
  `tests/privacy.test.ts` (an export row in the erasure test). Docs: BACKUPS, MEDIA, ADMIN_MENU, settings/admin-ui, D-138.
- **Commands (local, Node 26).** `vitest run --maxWorkers=2` (full suite, after the rebase onto #278): 169 files passed,
  1 skipped; 1,886 tests passed, 1 skipped (`tests/content-export.test.ts` 12/12). `npm run lint`: 0 errors (the 6
  existing warnings in `src/lib/reports/`). `npm run typecheck`: pass. `next build`: not run locally (CI's image job
  builds the PR).
- **Manual steps.** None required. The archive deletion relies on the app (24 h); the bucket's lifecycle rule for
  `jithendar/www/tmp/` (docs/MEDIA.md) is the backstop and should already exist.

## AI-suggested SEO title and meta description in the post and page editors (2026-12-03, owner plan P11, D-131)

- **First check.** The editors (`PostEditor.tsx`, `PageEditor.tsx`, `EditorChrome.tsx` and their actions) had no way
  to generate either field; the nearest was the post's Search insights page, whose "Generate proposals" can store up
  to three LLM search titles and one meta description for an admin to accept into the working copy. Pages had nothing.
- **What changed.** ✨ Suggest title / ✨ Suggest description under the two fields (sidebar → Search appearance) of both
  editors. A model suggests up to three options from the title, summary and body in the editor (unsaved edits
  included), the field's current text and, once saved, the page's top Search Console queries (28 days), following the
  SEO agent's style guide (`seo-intel/style-guide.ts`). Five candidates come back as structured output; options outside
  the editor's limits (`seo/field-limits.ts`), repeats, or with a number or year the article does not state
  (`figuresMissing`, the infographics' rule) are dropped; when none survive the model is asked once more with the
  reasons. **Use** fills the field; nothing is saved until Save/Update. One call through `modelJson` on the site's key
  and the fast alias (`seo_llm_usage` purpose `seo_meta_suggest`, log line, metric); the key's and team's budget is
  read from `/key/info` first and `budget_exceeded` is treated the same. The buttons are disabled with the reason when
  LiteLLM is not configured or the budget is used up. Same permission as editing; 30 suggestions per person per 10
  minutes. No migration, no new setting.
- **Files.** `src/lib/seo/meta-suggest.ts`, `src/lib/seo/meta-suggest-rules.ts`, `src/app/admin/_actions/seo-suggest.ts`,
  `src/components/admin/editor/SeoSuggest.tsx` (new); `src/app/admin/posts/PostEditor.tsx`,
  `src/app/admin/pages/PageEditor.tsx`, `src/lib/seo-intel/drafts.ts` (`topQueriesFor` exported),
  `src/lib/infographics/spec.ts` (`figuresMissing`), `src/lib/user-guide.ts` (entry "Suggest an SEO title or meta
  description"); `tests/seo-meta-suggest.test.ts`, `tests/seo-meta-suggest-ui.test.tsx` (new). Docs: D-131,
  `docs/EDITOR.md`, `docs/LLM_GATEWAY.md`.
- **Verified locally** (2026-12-03): `vitest run --maxWorkers=2` 170 files passed, 1 skipped; 1,894 tests passed,
  1 skipped (new: `tests/seo-meta-suggest.test.ts` 15, `tests/seo-meta-suggest-ui.test.tsx` 5); `npm run lint` 0
  errors (master's 6 warnings); `npm run typecheck` passes. `npm run build` **not run** locally (CI's image job
  builds it); no real model was called (a LiteLLM stand-in in the tests) and the buttons were not looked at in a browser.
- **Manual steps.** None. The buttons work once LiteLLM is configured and the fast alias is allowed for the site's key.

## Sticky (pinned) posts: listed first on the homepage, collection and category pages (2026-12-03, owner plan P8, gap 18 part 1, D-128)

- **What changed.** (1) Posts can be **pinned** (migration `0062_sticky_posts.sql`: `post.pinned_at`, null = not
  pinned, and an optional `post.pinned_until`). The editor's Status & publishing panel has **Pin to the top** and
  **Pinned until** (IST); they save through the normal path (version check, revision, audit `pin`). Only admins change
  a pin; authors see it read-only and their saves keep it; saves that do not send the fields keep it; a duplicate is
  not pinned. The REST API writes `pinned`/`pinnedUntil` and reads `pinnedAt`/`pinnedUntil`. (2) **Pinned order** is
  most recently pinned first; a pin in force keeps its time on later saves. (3) A pin whose end has passed counts as
  not pinned at once (UTC, when a page renders): no job. (4) **Listing data layer**: `pinnedFirst()`
  (`src/lib/content/pins.ts`) is applied by `collectionListing`, `categoryListing` and the new `homeListing` (homepage
  Latest and Projects sections) in `src/lib/pages/listings.ts`. It reorders the same list, so pagination on it shows
  each post once and page boundaries are fixed. `getPublishedContent()` stays newest first: feeds, sitemaps, the news
  sitemap, `llms.txt`, search, related reading, tag and author pages keep date order. (5) Appearance → Blog & articles
  → **Pinned posts**: "Pinned posts at the top (at most)" (`blog.listing.maxPinned`, empty = no limit, 0 = date order)
  and "“Pinned” label on cards" (`blog.listing.showPinnedLabel`, off). (6) A pin change on a live post purges
  Cloudflare's copies of its listings, without an IndexNow ping or a moks-rag sync. Posts shows "Pinned", "Pinned
  until …" or "Pin ended …" under the status.
- **Files.** `src/db/migrations/0062_sticky_posts.sql`, `src/db/rollback/0062_sticky_posts.down.sql`,
  `src/db/schema.ts`, `src/lib/content/{pins (new),load,db-source,index}.ts`, `src/lib/pages/listings.ts`,
  `src/components/sections/HomeSections.tsx`, `src/components/{ArticleList,ContentTypeBadge}.tsx`,
  `src/lib/site-config/schema.ts`, `src/app/admin/appearance/{fields,panels}.tsx`, `src/lib/posts.ts`,
  `src/lib/post-form.ts`, `src/app/admin/posts/{PostEditor,BulkPosts,page}.tsx`,
  `src/app/admin/posts/{[id],new}/page.tsx`, `src/app/api/v1/_lib.ts`, `src/lib/user-guide.ts` (Pinned (sticky)
  posts), `src/lib/user-guide-settings.ts`; `tests/sticky-posts.test.tsx` (new). Docs: `docs/seo/DECISIONS.md`
  (D-128), `docs/EDITOR.md`, `docs/APPEARANCE.md`, `docs/CONTENT_MODEL.md`, `docs/settings/admin-ui.md`.
- **Commands.** `vitest run --maxWorkers=2` (whole suite, Node 26, PGlite, rebased on master): 167 files passed, 1
  skipped; 1,860 tests passed, 1 skipped (`tests/sticky-posts.test.tsx`: 16). `npm run lint`: 0 errors (6 old warnings
  in `src/lib/reports/`). `npm run typecheck`: clean. `next build` not run locally (CI's image job builds it).
- **Not covered.** Only RSS feeds exist (no Atom or JSON feed to keep in date order). MDX files cannot pin. No
  "Pinned" filter in Admin → Posts.
- **After release (owner).** Nothing required: the migration runs on start, nothing is pinned and the cap is empty.
  Pin posts in the editor; set Appearance → Blog & articles → Pinned posts if you want a cap or the label, then
  Publish the appearance draft.

## Title and meta description templates per type of page (2026-12-03, owner plan P6, D-126)

- **What changed.** Appearance → SEO & integrations has a new panel, **Title and description templates**: a title
  template and a meta description template for Articles, News, Projects, Pages, Topic pages, Tag pages, Author pages
  and the Search page, each with a live `SearchPreview` of one of the site's own pages (listings also show page 2).
  Variables `{title}`, `{site}`, `{sep}`, `{category}`, `{author}`, `{page}`, `{year}` and, in descriptions,
  `{description}`; unknown or unavailable variables block Publish. Empty parts collapse with their separator; a
  template gives the whole title (`title.absolute`), so the site name is never added twice. A post's or page's own SEO
  title and meta description always win. Empty templates (the default) leave every title and description as before.
  The search page now has `generateMetadata` (it read static metadata).
- **Files.** `src/lib/seo/title-templates.ts` (new: render, validate, precedence), `src/lib/seo/metadata.ts`
  (`pageMeta`), `src/lib/site-config/schema.ts` (`seo.templates`), `src/lib/pages/article.tsx`,
  `src/lib/pages/listing.tsx`, `src/lib/pages/listings.ts` (listing template types, `SEARCH_PAGE`),
  `src/app/[page]/page.tsx`, `src/app/search/page.tsx`, `src/app/admin/appearance/{panels.tsx,page.tsx,AppearanceEditor.tsx}`
  (panel, previews from real content), `src/components/admin/editor/EditorChrome.tsx` (`SearchPreview` `absolute`),
  `src/lib/user-guide.ts` (FAQ `faq-title-templates`), `src/lib/user-guide-settings.ts`; `tests/title-templates.test.tsx`
  (new). Docs: `docs/seo/DECISIONS.md` (D-126), `docs/APPEARANCE.md`, `docs/settings/admin-ui.md`,
  `docs/seo/DISCOVERY.md`.
- **Commands.** `vitest run --maxWorkers=2` after rebasing on master: 167 files passed, 1 skipped; 1,858 tests passed,
  1 skipped. `npm run lint`: 0 errors, 6 warnings (pre-existing, `src/lib/reports/`). `npm run typecheck`: passes.
- **Not covered.** The Articles, News and Projects listings keep their built-in search titles; the post and page
  editors' search previews do not apply templates yet. No migration (the site configuration is one JSON document).

## Infographics for posts and pages; image generation fixes (2026-12-03, D-141)

- **What changed.** (1) **Infographics**, drawn by the site (next/og: Satori + Resvg) from structured text, never by an
  image model: five layouts (key numbers, process, comparison, timeline, checklist), three shapes, light/dark. In the
  post and page editors: 📊 in the toolbar and Insert → *Infographic* (inline) and *Make an infographic cover*. Optional
  **✨ Draft from the text** (LiteLLM text call, `media_infographic` usage rows); any drafted item with a figure the
  article does not contain is dropped and listed. The author edits every field and previews; saving stores the PNG with
  alt text from the items, the full text equivalent in the description and tags `infographic` + layout (audit
  `media.infographic`). Works without LiteLLM ("Start blank"). (2) **Visual crew:** a label dropped by `checked_labels`
  but still quoted in the prompt is now a prompt problem (one rewrite, then `drop_quoted`). (3) **Media flow:** the
  reviewer's image copy is reused by the librarian. (4) **Generation form:** changing the purpose switches to its default
  look unless the author chose another (`withPurpose`). (5) **Block editor:** Generate from the image picker passes the
  section hint (an illustration, not a cover). (6) **Pages:** the cover prompt includes the page's summary and section
  headings. (7) The image model's "Infographic" purpose points to the exact-text infographic.
- **Files.** New: `src/lib/infographics/{spec,render,draft,service}.ts(x)`,
  `src/components/admin/GenerateInfographicDialog.tsx`, `src/app/api/admin/media-gen/infographics/{route,draft/route,preview/route}.ts`,
  `tests/infographics.test.ts`. Changed: `src/components/admin/{GenerateImageDialog,CoverImagePicker}.tsx`,
  `src/components/admin/editor/BlockEditor.tsx`, `src/components/admin/media-gen/GenerationForm.tsx`,
  `src/app/admin/media/generate/Workspace.tsx`, `src/app/admin/{posts/PostEditor,pages/PageEditor}.tsx`,
  `src/lib/media-gen/{options,catalog}.ts`, `src/lib/user-guide.ts` (Infographics), `seo-agent/app/crews/visual.py`,
  `seo-agent/app/flows/media.py`, `seo-agent/tests/test_media_flow.py`. Docs: MEDIA_GENERATION (Infographics), D-141.
- **Commands (local, sandboxed).** `npm run typecheck`: pass. `eslint .`: 0 errors (6 existing warnings in
  `src/lib/reports/`). `vitest run --maxWorkers=4`: 130 files passed, 33 failed; the same 33 files fail identically on an
  untouched `origin/master` checkout in this sandbox (site files, network, PGlite data dir), so none is from this change;
  `tests/infographics.test.ts` 11/11, `media-generation`, `media-alt-text`, `user-guide` pass. `pytest
  seo-agent/tests/test_media_flow.py`: 26 passed (`test_news_ml.py` has 2 failures that also fail on master).
  `npm run build`: **not run** (the review worktree links `node_modules` from another folder, which Turbopack refuses;
  CI builds the PR).
- **Open issues / next.** Infographics in Media → Generate (editors only for now); a bold font for the renderer (only
  Geist Regular ships with next/og); non-Latin text needs a font fetch at render time. Not changed (owner decision, cost
  or provider compatibility): a default 16:9 image size, `MEDIA_IMAGE_MAX_ATTEMPTS` default.
- **Manual steps.** None. Drafting uses the existing LiteLLM key and budget; infographics need media storage (R2).

## Privacy tools: personal-data export and erasure (2026-12-03, owner plan P19, D-139)

- **What changed.** (1) Account settings has **Your data** (download everything the site stores about you as one JSON
  file) and **Delete your account** (needs a sign-in within the last hour and working email; a signed link, valid 24
  hours and once, opens `/account/delete`, which shows what is erased, anonymised and kept and deletes only on its
  button; without email the page says so and offers no button). (2) **Users → Privacy requests** (`/admin/privacy`):
  export or erase by email address (erase: review, type the address again, recent sign-in), and the list of every
  export and erasure with status; flags an erased account that a restored backup brought back. (3) Erasure deletes the
  account and personal data, **anonymises comments** (`comment.user_id` nullable, shown as "Former member"), keeps
  **invoices and payments** (listed to the person before and after), clears attendee details from bookings, replaces
  the address in the audit log and staff attribution columns with "erased user", refuses the last admin and accounts
  that own posts. (4) One **inventory** of every table that holds personal data (`src/lib/privacy/inventory.ts`, also in
  docs/PRIVACY.md) with a test that fails on an unclassified `user_id`/email column or foreign key to `user`. (5) Every
  request and completion is audited (`privacy.*`, counts only) and recorded in `privacy_request`; exported data is
  never stored. The Practice export is reused (`exportPracticeData`, now with `audit: false` for this caller).
- **Files.** New: `src/lib/privacy/{inventory,service,tokens,http}.ts`, `src/app/api/account/export/route.ts`,
  `src/app/api/admin/privacy/export/route.ts`, `src/app/account/delete/{page,ConfirmDeletion}.tsx`,
  `src/app/account/settings/PrivacyControls.tsx`, `src/app/admin/privacy/{page,PrivacyTools,actions}.tsx|ts`,
  `src/components/privacy/download.ts`, migration `0052_privacy_requests.sql` (+ rollback), `docs/PRIVACY.md`,
  `tests/privacy.test.ts`, `tests/privacy-inventory.test.ts`. Changed: `src/db/schema.ts` (`privacyRequest`,
  `comment.userId` nullable), `src/lib/comments.ts` and `src/lib/dashboard.ts` (left joins, "Former member"),
  `src/app/account/{actions.ts,settings/page.tsx}`, `src/app/login/page.tsx` (re-auth wording),
  `src/app/admin/layout.tsx`, `src/lib/admin-menu.ts`, `src/lib/audit.ts` (severities), `src/lib/audit-query.ts`
  ("Users & roles" includes `privacy.`), `src/lib/backup/catalog.ts` (`privacy_request` append), `src/lib/users.ts`
  (`endSessions` exported), `src/lib/profile.ts` (`deleteOwnAvatar` exported), `src/lib/practice/profile.ts`,
  `src/lib/user-guide.ts` (Privacy requests, Personal data: export and deletion, FAQ), `tests/backup-catalog.test.ts`.
  Docs: docs/PRIVACY.md (new), D-139, ADMIN_MENU, AUTH, COMMENTS, EMAIL, BACKUPS.
- **Commands (local, Node 26).** `vitest run --maxWorkers=3`: 154 files passed, 1 skipped; 1,696 tests passed, 1
  skipped (new: `tests/privacy.test.ts`, `tests/privacy-inventory.test.ts`). `npm run lint`: 0 errors (master's 6
  warnings). `npm run typecheck`: passes. `npm run build` not run locally (CI's image job builds it). Not tried
  against a real email provider or the cluster.
- **Not done / differs.** Admin → Users → Delete is unchanged (it still deletes the account's comments through the
  foreign key); the guide sends people's requests to Privacy requests. A restore of an older backup brings an erased
  account back (flagged on the page; erase again): the restore does not re-erase on its own. Ask the Blog questions
  are not stored per person, so they are neither exported nor erased (said in the export and the docs).
- **Manual steps.** None required: the migration runs at start-up. Email must be configured for people to delete their
  own accounts (otherwise Account settings says it cannot, and admins can still erase from Privacy requests).

## Redirect manager: Admin → AI & SEO → Redirects, 410 rows, hits (2026-12-03, plan P2, D-122)

- **What changed.** A page to list, search, sort, add, edit and delete the `redirect` table, with the site folder's
  `config/redirects.json` and `config/gone.json` shown read-only and labelled with their file. A save is checked in
  `src/lib/redirect-manager.ts`: no redirect from a live address (`src/lib/live-paths.ts`: published post, page,
  category, tag with posts, author, app route, public file), none where the site folder has a rule, internal paths
  only unless "External target" is ticked, no loops, no chains (the target is followed to its end; rows that ended at
  the source are re-pointed, as `recordRedirect` does). A row can answer **410 Gone** instead. Every change is in the
  audit log (`redirect.create|update|delete`, notice). The proxy now answers database rows itself (308 or 410), after
  the site folder's rules and only while nothing is live at the path, from a per-process copy of the table (30 s,
  cleared by the new `redirects` cache-bus kind and by `content`); hits are counted in memory and written every 10 s.
  `?from=` / `?to=` prefill the add form, and `redirectCovering()` / `pathsCoveredByRedirects()` /
  `redirectManagerHref()` are there for the 404 log (P9). Migration 0049 adds `gone`, `hits`, `last_hit_at`,
  `updated_at`, `created_by`.
- **Files.** `src/db/migrations/0049_redirect_manager.sql`, `src/db/rollback/0049_redirect_manager.down.sql`,
  `src/db/schema.ts`, `src/lib/redirects.ts` (proxy copy, hit buffer, 410 rows skipped by `findRedirect`),
  `src/lib/redirect-manager.ts` (new), `src/lib/live-paths.ts` (new), `src/proxy.ts`, `src/lib/cache-bus.ts` (kind
  `redirects`), `src/app/admin/(growth)/redirects/page.tsx` (new), `src/app/admin/layout.tsx`, `src/lib/admin-menu.ts`,
  `src/components/seo/sections.ts`, `src/lib/audit.ts`, `src/lib/audit-query.ts`, `src/lib/seo-intel/broken-links.ts`
  and `urls.ts` (410 rows are not redirects), `src/lib/backup/service.ts` (comment), `src/lib/user-guide.ts`;
  `tests/redirect-manager.test.tsx` (new). Docs: `docs/seo/DECISIONS.md` (D-122), `docs/SEO_ANALYTICS_ADS.md`,
  `docs/ADMIN_MENU.md`, `docs/OBSERVABILITY.md`, `docs/BACKUPS.md`, `sites/README.md`.
- **Commands.** Full suite (`vitest run --maxWorkers=3`, Node 26, PGlite): 153 files passed, 1 skipped; 1700 tests
  passed, 1 skipped. `tests/redirect-manager.test.tsx`: 25 passed. `npm run lint`: 0 errors (6 warnings, all in files
  this change does not touch). `npm run typecheck`: clean. `next build` not run locally (CI's image job builds it).
- **Not covered.** No bulk import/export of redirects and no regex or wildcard rules (exact paths only, as before). The
  menu entry is in AI & SEO, so it is hidden while the SEO agent module is not set up (the page itself works without it).
- **Manual steps.** None: migration 0049 runs at start. Rows recorded by slug changes keep working unchanged.

## AI alt text for the media library: suggested by a vision model, saved only on Accept (2026-12-03, plan P12, D-132)

- **First check.** The media library could not write alt text with AI: nothing in `src/app/admin/media/*` or
  `src/lib/media.ts` called a model. Model-written alt text existed only for images the Visual crew generates
  (`seo-agent/app/flows/media.py`) and for news covers (`seo-agent/app/news/desk.py`). So it was built.
- **What changed.** (1) Attachment details → **✨ Suggest alt text** (staff): a vision model describes the image; the
  suggestion is shown under the Alt text field, editable, with what to check (people visible, may name a person,
  shortened), and is saved only with **Accept and save** (through `updateMediaDetails`: title, caption, description
  and tags kept; audited) or dropped with **Reject**. (2) The library page's **✨ Suggest alt text for N images**
  (admins): a background run in batches of 10 on the job queue (kind `media_alt_text`) with progress and Stop; its
  suggestions go to the new review queue **Media → Alt text suggestions** (`/admin/media/alt-text`), never straight to
  the images; public images only. (3) **Settings → AI & models → AI alt text**: the vision alias
  (`MEDIA_ALT_TEXT_MODEL`, empty = `LITELLM_MODEL`) and whether LiteLLM says it reads images. (4) Rules
  (`alt-text-rules.ts`): at most 125 characters cut at a word, no leading "Image of" / "Picture of" / "Photo of", no
  names (prompt + flags; the reviewer is the guard). (5) Only a 1024 px JPEG of the image is sent, never its file
  name, title or caption.
- **Vision and budget.** Used only when LiteLLM's `/model/info` says `supports_vision: true` for the alias (read with
  media-gen's `aliasInfo`); otherwise the message says so and nothing is sent. Calls go through `lib/llm/client.ts` on
  `LITELLM_API_KEY`: the key's and team's budget is checked first (`/key/info`) and LiteLLM's `budget_exceeded` is
  reported the same way (a bulk run stops). Each call writes a `seo_llm_usage` row (purpose `media_alt_text`), a log
  line and the `seo_llm` metric; suggestions and runs keep their cost.
- **Files.** `src/lib/media-gen/alt-text.ts`, `src/lib/media-gen/alt-text-rules.ts` (new);
  `src/app/admin/media/alt-text-actions.ts`, `AltTextSuggest.tsx`, `AltTextBulk.tsx`, `alt-text/page.tsx`,
  `alt-text/AltTextQueue.tsx` (new); `src/app/admin/media/MediaLibrary.tsx` (the button in Attachment details),
  `src/app/admin/media/page.tsx` (the bulk panel); `src/app/admin/settings/sections/media-alt-text.tsx` (new) and
  `index.ts`; `src/lib/runtime-settings.ts` (group `media-alt-text`), `src/lib/settings-areas.ts`,
  `src/lib/scheduler.ts` (job handler), `src/lib/user-guide.ts` (Media guide, FAQ); migration
  `0051_media_alt_text.sql` + rollback, `src/db/schema.ts` (`media_alt_suggestion`, `media_alt_run`); tests
  `tests/media-alt-text.test.ts`, `tests/media-alt-text-ui.test.tsx` (new), `tests/settings-area.test.tsx`. Docs:
  D-132, `docs/MEDIA.md` (AI alt text), `docs/LLM_GATEWAY.md`, `.env.example`.
- **Commands.** `npm run typecheck` passes; `npm run lint` 0 errors (the 6 warnings already on master, in
  `src/lib/reports/`); `vitest run --maxWorkers=3` 155 files (154 passed, 1 skipped), 1,709 tests (1,708 passed, 1
  skipped), the new `media-alt-text` files 33 tests. `npm run build` not run here (CI's image job builds it).
- **Manual steps.** None required. To use it: make sure the alias in Settings → AI & models → AI alt text (default
  `LITELLM_MODEL`) is a chat model whose model info in LiteLLM says `supports_vision: true` (the section shows it), and
  that `LITELLM_API_KEY` may use it. Not tried against a live LiteLLM or a real image model here.
- **Not done.** The review queue is not in the admin menu (it is linked from the library page whenever suggestions
  wait, and from the settings section), to keep the shared nav files untouched.

## Robots.txt and the AI crawler policy in Settings (2026-12-03, owner plan P4, D-124)

- **What changed.** New section **Settings → Search & SEO → Robots.txt & AI crawlers** (`robots`, shown with or
  without the SEO agent): allow or block AI answer engines and model training (empty = site.json's `aiCrawlers`, which
  stays the default), per-crawler exceptions, and extra robots.txt rules (User-agent, Allow, Disallow, Crawl-delay,
  comments, blank lines; every other line is an error naming its line). Rules that keep every crawler or a search
  engine (Googlebot, Bingbot, Applebot, DuckDuckBot, YandexBot) from `/` or a sitemap are saved only with a
  confirmation box, once. A live preview under the form is the production file (the same pure builder the route
  uses). A save applies on every replica at once (cache bus) and queues a Cloudflare purge of `/robots.txt`. Outside
  production robots.txt is unchanged (`User-agent: * / Allow: /`, no settings read). The extra rules are merged so
  every crawler keeps one group (rules for `*` reach every allowed crawler; a blocked AI crawler takes no Allow; the
  generated `Allow: /` is dropped where a group disallows `/`), see D-124. With nothing saved the file is byte for
  byte as before. The technical audit checks robots.txt against the effective policy (it read site.json only), names
  exceptions, and warns when the served robots.txt is not the one the settings produce (stale cache).
- **For siblings.** `effectiveAiCrawlerPolicy()` (`src/lib/seo/robots-settings.ts`) is the one effective policy (P5:
  Content-Signal lines); `ROBOTS_SITEMAPS` in `src/lib/seo/robots.ts` is the one list of advertised sitemaps (P13:
  `/video-sitemap.xml`), which the confirmation check also uses.
- **Files.** `src/lib/seo/ai-crawlers.ts` (overrides, `mergeAiCrawlerPolicy`, `aiCrawlerByToken`,
  `aiCrawlerExceptions`), `src/lib/seo/robots-rules.ts` (new: line-by-line parser, Google-style matching),
  `src/lib/seo/robots.ts` (pure builder `buildRobotsTxt`, merge, `checkRobotsSettings`, `ROBOTS_SITEMAPS`),
  `src/lib/seo/robots-settings.ts` (new: `setting` row `robots`, effective policy, save, purge, audit `seo.robots`),
  `src/app/robots.txt/route.ts`, `src/lib/seo-intel/technical.ts` (`checkServedRobots`, effective policy),
  `src/lib/settings-areas.ts`, `src/app/admin/settings/sections/{index.ts,robots.tsx,RobotsSettings.tsx,robots-actions.ts}`,
  `src/app/admin/(growth)/technical/page.tsx` (link to the section), `src/lib/user-guide.ts` (new entry
  `robots-txt`, Settings and Technical health), `src/lib/user-guide-settings.ts`; tests `tests/robots-settings.test.tsx`
  (new), `tests/settings-area.test.tsx`, `tests/user-guide.test.ts`. Docs: D-124, `docs/seo/OPERATIONS.md`,
  `docs/seo/DISCOVERY.md`, `docs/SETTINGS.md`, `sites/README.md`.
- **Commands (2026-12-03, local).** `vitest run --maxWorkers=3`: 153 files passed, 1 skipped; 1,692 tests passed, 1
  skipped. Afterwards (one test added) the 8 affected files: 146 passed. `npm run lint`: 0 errors (master's 6
  warnings). `npm run typecheck`: passes. `next build` not run locally (CI's image job builds it).
- **No migration** (the `setting` table is key/value; reserved 0062 not used).
- **Manual steps.** None required. With Cloudflare purging off (Settings → System → Cloudflare cache), a change
  reaches readers of Cloudflare's copy within the route's one-hour `max-age`.

## Readers' sitemap at /sitemap, from the same list as sitemap.xml (2026-12-03, owner plan P1, D-121)

- **What changed.** A public, indexable HTML sitemap at `/sitemap`: Pages (home, Admin → Pages, Hire me), Topics,
  Authors, then Articles, News and Projects with their articles under their category, newest first, and the public
  user manual while it is public. Canonical `/sitemap`, `BreadcrumbList` JSON-LD, ISR like the other public pages.
  `src/lib/seo/sitemap.ts` now builds one list, `sitemapEntries()`, that both `/sitemap.xml` and the page read, and
  decides what is listed in one place (`isListedArticle()`, `isListedPage()`), so the two cannot disagree and a later
  hidden kind of post (P15) is excluded from both at once. Appearance → Footer → **Sitemap link** (off by default)
  adds "Sitemap" next to the policy links and, while on, lists `/sitemap` in `sitemap.xml`. `sitemap` is a reserved
  page slug, an app route for the admin bar, a known internal route for the link checker and a menu destination;
  Cloudflare purges `/sitemap` with `/sitemap.xml` when a post changes, and both when a page is saved, trashed or
  restored.
- **Not as written.** The plan's "members-only-hidden" content does not exist: members-only posts show a public
  preview with paywall markup and were already in `sitemap.xml`; they stay in both (D-121).
- **Files.** `src/lib/seo/sitemap.ts`, `src/lib/seo/html-sitemap.ts` (new), `src/app/sitemap/page.tsx` (new),
  `src/lib/site-config/schema.ts` (`footer.showSitemap`), `src/app/admin/appearance/panels.tsx`,
  `src/app/admin/appearance/menus.tsx`, `src/components/SiteFooter.tsx`, `src/lib/site-pages.ts`,
  `src/lib/admin-bar.ts`, `src/lib/content/links.ts`, `src/lib/cdn-purge.ts`, `src/lib/user-guide.ts`
  (FAQ "Is there a sitemap page for readers?"), `src/lib/user-guide-settings.ts`; `tests/html-sitemap.test.ts` (new).
  Docs: D-121, `docs/SEO_ANALYTICS_ADS.md`, `docs/CONTENT_MODEL.md`, `docs/settings/admin-ui.md`.
- **Verified locally** (2026-12-03): `vitest run --maxWorkers=3` 153 files passed, 1 skipped; 1,684 tests
  passed, 1 skipped; `tests/html-sitemap.test.ts` (9 tests) also passed on its own after its last change;
  `npm run lint` 0 errors (master's 6 warnings); `npm run typecheck` passes. A two-route Next 16.4.6 build
  (`app/sitemap.ts` + `app/sitemap/page.tsx`) listed and served `/sitemap` and `/sitemap.xml` side by side.
  `npm run build` of the app **not run** locally (CI's image job builds it); the page was rendered in a test, not
  looked at in a browser.
- **Manual steps.** None required. To link the page: Admin → Appearance → Footer → Sitemap link, then Publish.

## Cornerstone articles: a flag, a link priority after the cut-off, a stale reminder (2026-12-03, owner plan item 10, D-127)

- **What changed.** (1) Posts have a **Cornerstone article** flag (migration `0050_cornerstone_posts.sql`,
  `post.cornerstone`), ticked in the editor under Search appearance and saved through the normal save path (version
  check, revision, audit; the REST API reads and writes `cornerstone`). It is not frontmatter and not a visible
  change (no purge, IndexNow or RAG sync on its own). Posts → **Cornerstone only** filters the list, which marks such
  posts. (2) Internal linking adds **`links.cornerstoneBonus`** (Settings → Search & SEO → Content & links; empty =
  no bonus, the owner sets it) to a cornerstone target's score after the relevance cut-off: it reorders targets that
  already qualify and never admits one below the cut-off; every limit still applies. The link graph lists cornerstone
  articles first. (3) A published cornerstone article whose last **substantive** update (`updated_at`, else
  `published_at`: moved only by "Substantive update" or a substantive SEO draft, never by autosaves or ordinary saves)
  is **`thresholds.cornerstoneStaleDays`** (180; 0 = off) or more days old becomes a `cornerstone_stale`
  recommendation (AI draft category freshness) and is listed in the weekly and monthly briefings (admin page, email
  text, CSV; the agent's PDF and narrative facts). A pending, unreviewed reminder that no longer applies is removed by
  the next recommendations run unless an SEO draft names it. (4) The SEO settings form saves an emptied optional
  number as null (`OPTIONAL_NUMBERS`).
- **Files.** `src/db/migrations/0050_cornerstone_posts.sql`, `src/db/rollback/0050_cornerstone_posts.down.sql`,
  `src/db/schema.ts`, `src/lib/posts.ts`, `src/lib/post-form.ts`, `src/app/admin/posts/{PostEditor,BulkPosts,page}.tsx`,
  `src/app/api/v1/_lib.ts`, `src/lib/seo-intel/{settings,settings-meta,internal-links,rules,data,recommendations,reports,drafts}.ts`,
  `src/components/seo/SettingsForm.tsx`, `src/app/admin/(growth)/{links,recommendations,reports/[id]}/page.tsx`,
  `src/lib/seo-agent/skills.ts` (tag help), `src/lib/user-guide.ts` (Cornerstone articles); agent
  `seo-agent/app/reports_pdf.py`, `seo-agent/app/crews/report.py`, `seo-agent/tests/conftest.py`,
  `seo-agent/tests/test_report_cornerstones.py` (new); `tests/cornerstone.test.tsx` (new). Docs:
  `docs/seo/INTERNAL_LINKING.md`, `docs/seo/DECISIONS.md` (D-127), `docs/seo/SCORING.md`, `docs/seo/REPORTS.md`,
  `docs/EDITOR.md`.
- **Commands.** `vitest run --maxWorkers=3` (whole suite, Node 26, PGlite): 153 files passed, 1 skipped; 1,690 tests
  passed. `npm run lint`: 0 errors (6 old warnings in `src/lib/reports/`). `npm run typecheck`: clean. Agent
  (`seo-agent/`, uv, Python 3.13): `ruff check app tests` clean, `mypy app` clean, `pytest` with a local pgvector
  PostgreSQL 17: 822 passed, 3 skipped, 7 failed (the LightGBM tests, missing `libomp` on this Mac; local only, as on
  master).
- **Not covered.** The v1 related-article candidates of the recommendation rules and the ML priority model's category
  features are unchanged (D-127). MDX files cannot set the flag.
- **After release (owner).** Tick Cornerstone article on your key posts. Set Cornerstone Bonus in Settings → Search &
  SEO → Content & links if you want internal linking to prefer them (empty = no bonus). Reminders start at 180 days
  (Scoring & rules → Cornerstone Stale Days).

## Bulk SEO editing in Posts (2026-12-03, owner plan P3, D-123)

- **What changed.** Posts → **Bulk SEO editing** (`/admin/posts/seo`, a link next to New post) is a table of posts
  with their SEO title, meta description and noindex as fields, with the editor's counters, and filters for missing
  SEO title, missing or short meta description (under 70, the SEO checks' minimum), noindex, section and category.
  Authors see their own posts. Save sends the changed rows only to `bulkSeoAction`, which saves each through
  `saveExisting`, the function the editor's Save draft / Update now calls too (`updatePost` with the row's loaded
  version and `incompleteDrafts`): same permission, validation, version check, revision and audit entry. A row that
  fails is reported with its reason (conflict, validation, permission) and keeps its edit in the browser; the others
  are saved. A conflict offers Load latest or Overwrite with mine. The editor's inline limits (SEO title 110; summary
  and meta description 50–160) and counter texts moved to `src/lib/seo/field-limits.ts`; the numbers are unchanged.
- **Files.** `src/app/admin/posts/actions.ts` (`saveExisting`, `bulkSeoAction`), `src/app/admin/posts/seo/page.tsx`
  and `BulkSeo.tsx` (new), `src/app/admin/posts/page.tsx` (link), `src/app/admin/posts/PostEditor.tsx` (counters
  from the shared module), `src/lib/seo/field-limits.ts` (new), `src/lib/user-guide.ts` (Bulk SEO editing),
  `tests/bulk-seo.test.ts` (new), `docs/EDITOR.md`, `docs/seo/DECISIONS.md` (D-123).
- **Tests.** `tests/bulk-seo.test.ts`: a batch with one stale-version row saves the others and reports the stale one
  (revisions and audit entries per saved row, overwrite on the newer version keeps its other fields); a published
  post's too-short SEO title is refused while an incomplete draft saves with warnings; an author cannot edit another
  author's post; no session, a demo account, malformed rows and more than 200 rows refuse the batch; the filters and
  author scoping against PGlite; the rendered page shows the editor's limits and counters.
- **No migration, no setting.** Nothing to do after release.
- **Not covered.** Pages have no bulk SEO view, and the page editor keeps its own copy of the same numbers. Locked posts
  (P16) are not considered yet.

## Crews and flows defined in YAML, at run time: objective, skills, step answers, Content labels (2026-12-02, owner request)

- **What changed.** (1) A crew's **objective** (`crewai_crews.objective`) is now one line of every agent's system prompt:
  code crews get it from `GET /internal/seo-agent/crew-configs` (one row per crew with an active version or an
  objective), spec crews inside the spec `GET /custom-crews` serves; test runs keep it. (2) **Skills reach spec crews**:
  a spec crew runs as `custom_<key>` but its skills are matched on `<key>.<agent>` / `<key>.*`; the web app accepts such
  references when the spec crew exists (also on import) and lists spec crews on the Skills page. (3) A step flow's
  **crew steps keep the crew's whole answer** (`answer` in the step detail, redacted, at most 60,000 characters, while
  step inputs and outputs are kept), shown under Steps in detail on the run page, so a flow that ends in a report shows
  its result. (4) The six `news_*` code flows' default labels are **Content …** (Content draft, Content ingest, Content
  image, Content model training, Content style review, Content playground); table and flow names stay (D-99).
- **Files.** Agent: `app/crews/common.py` (`AgentDef.objective`, `objective_line`, `build_agents(skills_crew=…)`),
  `app/crews/config.py` (crew-config rows with objectives, `Effective.objective`), `app/crews/custom.py`
  (`CustomCrewSpec.objective`, empty left out of a dump, skills by key, `materialize` keeps it), `app/flows/crew_test.py`,
  `app/flows/custom.py` (`answer`), `app/flows/base.py`, `app/run_history.py` (`MAX_ANSWER`), `app/flows/__init__.py`
  (labels); `tests/test_spec_crew_runtime.py` (new), `tests/test_console.py`, `tests/test_flow_engine.py`. Web app:
  `src/lib/crewai/crews.ts`, `src/lib/crewai/catalog.ts` (`splitObjective`, `servedSpecs`), `src/lib/seo-agent/skills.ts`
  (`isSpecAgentRef`, `specCrewAgents`, `checkSpecAgents`), `src/lib/crewai/bundle/import.ts`, the Skills page,
  `src/components/crewai/StepInspector.tsx`, `src/components/crewai/CatalogDetails.tsx`, `src/lib/crewai/flows.ts`,
  `src/lib/seo-intel/settings-meta.ts`, `src/lib/user-guide.ts`; tests `agent-skills`, `crewai-console-config`,
  `crewai-catalog-ui`, fixture `config-catalogue.json` (labels). Docs: `docs/seo/CREWS.md` (Crew objective, Skills),
  `docs/seo/FLOWS.md` (Step detail).
- **Not covered.** The visual crew's agents still cannot be given skills (`CREW_AGENTS` lacks them; adding them needs a
  default skill per agent, which the tests require). This site's own flow labels come from crewconfig, not from these
  defaults.

## One article index: moks-rag's Qdrant instead of the agent's pgvector table (2026-12-01, owner request, D-119)

- **What changed.** Ask the Blog, the public MCP search, the crews' search tool, the news desk's site check, related
  articles and internal linking now read moks-rag's `cms_content` through `seo-agent/app/rag_index.py`
  (`MoksRagIndex`). The agent's pgvector index is no longer created, written or searched: `PgVectorIndex`, the chunk
  browser and `GET /chunks*` are removed. `/admin/article-index` shows the collection and the sync jobs. The site
  report's RAG page counts article index syncs. Ask the Blog's default floor is bge-m3's (0.52).
- **Files.** Agent: `app/rag_index.py` (new), `app/index.py`, `app/main.py`, `app/moks_rag.py` (`dense_score`,
  `min_dense_score`, `list_documents`), `app/config.py`, `app/rag_eval.py` (its scratch-table DDL moved in),
  `app/metrics.py`, `app/flows/maintenance.py`, `app/flows/publish.py`, `app/admin_settings/groups/retrieval.py`;
  `app/chunk_browser.py` removed; `tests/test_rag_index.py` (new), `tests/test_chunk_browser.py` removed, pgvector
  index tests removed from `test_postgres.py`, `test_review_llm_rag.py`, `test_execution.py`,
  `test_ask_and_chunks.py`. Web app: `src/app/admin/article-index/page.tsx`, `src/lib/seo-agent/client.ts`,
  `src/lib/reports/collect.ts`, `src/lib/reports/catalog.ts`, `src/lib/user-guide.ts`,
  `tests/seo-agent-chunks.test.ts`. Docs: `docs/seo/RAG.md` "The article index (D-119)", `docs/RAG.md`, D-119,
  `docs/seo/FLOWS.md`, `docs/seo/SECURITY.md`, `docs/settings/seo-agent.md`, the two READMEs.
- **Verified in the cloud session that wrote it** (2026-12-01): agent `ruff check` clean, `mypy app` clean, `pytest`
  802 passed, 21 skipped (the Postgres tests: no PostgreSQL 18 with pgvector there, **not run**; CI runs them); web
  `eslint .` 0 errors (master's 6 warnings), `npm run typecheck` passes, `vitest run` 152 files, 1,669 passed, 1
  skipped. `npm run build` **not completed**: the session could not fetch Google Fonts. **Not tried against a live
  rag-api or the cluster**: no retrieval quality was measured.
- **Manual steps, in this order.**
  1. The agent's deployment needs `RAG_API_URL` and `RAG_BEARER_TOKEN` (Secret `seo-agent-rag`, moks-rag
     `scripts/issue-service-token.sh moks-seo-agent`), and the web app's Hybrid RAG token must be set, or Ask the
     Blog answers only with its fallback.
  2. `cms_content` must hold the posts: Settings → Integrations → Hybrid RAG → Reindex all posts, then check
     `/admin/article-index`.
  3. Measure before readers do: moks-rag's `rag-eval` CronJob and `seo_ml_flow`'s `rag_eval` step, compared with the
     pgvector numbers in docs/seo/RAG.md.
  4. Clear or lower a "Lowest similarity" saved under Settings → Retrieval for bge-small (0.66).
  5. Later, when a rollback is no longer wanted: drop `seo_article_chunks` (docs/seo/RAG.md "Removing the old table").
- **Open.** D-119 "Open": the interim floor, the news desk's and internal linking's cutoffs on bge-m3, `RAG_MODE` and
  two metrics that no longer do anything, anchors of repeated headings, an edited post's cached answers (15 minutes),
  single replicas of rag-api and LiteLLM.

## moks-rag's models in Settings → ML & retrieval (2026-12-01, owner request, D-118)

- **What changed.** A **moks-rag models** card under the SEO models' card (`src/components/seo/RagMlCard.tsx`,
  `src/lib/rag/ml.ts`): each of moks-rag's models per collection with what it uses and why, its override, the latest
  training runs and Run training now. Routes `src/app/api/admin/rag/models/[kind]/route.ts` (PUT) and
  `src/app/api/admin/rag/models/run/route.ts` (POST), audit `rag.ml.*`. The rag client gains `mlModels`,
  `setMlOverride`, `requestMlRun` (GET and PUT). Shared with the SEO card: `MlModelRows`; `ModelOverride` takes an
  endpoint and a collection. `seoRoute` takes `auditPrefix`.
- **Files.** The above, `src/lib/rag/client.ts`, `src/lib/rag/sync.ts` (`currentRagConfig`),
  `src/lib/seo-intel/http.ts`, `src/components/seo/MlSettingsCard.tsx`, `src/components/seo/ModelOverride.tsx`,
  the ML section, `src/lib/user-guide.ts`, `docs/RAG.md` "Models", `docs/settings/admin-ui.md`, D-118,
  `tests/rag-ml.test.tsx`.
- **Manual step.** rag-api must give this site's token `"ml"`: moks-rag's phase 5 PR does
  (`deploy/k8s/rag-api/rag-api.yaml`). Until it is deployed the card says the token lacks it.
- **Verified locally** (2026-12-01, Node 26, `npm run site -- --copy` as CI does): `eslint .` 0 errors (the same 6
  warnings as master, none in these files); `npm run typecheck` passes; `vitest run` 152 files, 1,669 passed, 1
  skipped (`tests/rag-ml.test.tsx` 5 new); `npm run build` succeeds (its one warning, request-log.ts's `process.on`
  in the Edge runtime, is on master too). Not tried against a live rag-api.
- **Open.** The card shows only while the SEO agent is set up (the ML & retrieval section's condition).

## Optional prompt review before every crew (2026-11-29, owner request, D-116)

- **Agent** `crews/prompt_review.py`, called by `run_crew`; settings group `crew-prompts` (`CREW_PROMPT_REVIEW_MODEL`,
  empty: off); metric purposes. Fixed: `custom_flow` now adds its crew steps' tokens and cost to the run.
- **Web app** the group's card under Settings → AI & models → AI & drafts; user guide.
- **Verified locally** (2026-11-29): web lint, typecheck, 1,637 tests (1 skipped); agent ruff, mypy, pytest with
  pgvector Postgres: 772 passed, 3 skipped, 7 LightGBM ML tests fail for want of libomp on this Mac; a run
  pod's container (D-114) reads the alias saved in the admin; LiteLLM 1.111.1
  translating the request for OpenAI's endpoint (network mocked); web + agent + Postgres with a fake gateway: saved the
  alias in the browser, ran a two-task custom crew, saw the review call, its notes in both agent prompts, and the run's
  tokens and cost.
- **Not verified**: a real OpenAI model; the LiteLLM build mk4 runs; mk4. `next build` is left to CI.
- **Manual (owner)**: add the OpenAI model in LiteLLM and allow it for the agent's key, then name it in the setting.

## Image and video generation as background CrewAI jobs through LiteLLM (2026-11-29, owner brief, D-112)

- **Web app** `src/lib/media-gen/` (LiteLLM media client, capabilities from model info, service, jobs + watchdog,
  direct runner, agent callbacks), `/api/admin/media-gen/*`, Media → Generate (create, live job, history), rewritten
  editor dialogs, Settings → Image & video generation + Generation limits, media tags and "Generated with AI" details,
  migration 0047. Removed `gemini.ts`, `image-generation.ts`, `video-generation.ts`, their routes and settings.
- **Agent** `crews/visual.py`, `flows/media.py` (both flows schedulable, not MCP), webapp `media_*` calls; news covers
  use the LiteLLM image alias.
- **Verified locally** (2026-11-29): web 1,624 tests; agent 705 tests (7 LightGBM ML tests need libomp, which this Mac
  lacks); typecheck, lint, ruff, mypy, production build; live run of web + agent + Postgres + S3 emulator + LiteLLM 1.111 with a fake upstream: image and
  video jobs, editor dialog at 1440 px and 375 px, cancel, duplicate submit, reference edit, direct mode.
- **Not verified**: real image/video models; mk4.

## LiteLLM aliases renamed (2026-11-29, owner request, D-111)

- `moks-cms-default` → `cms-claude-sonnet-latest`, `moks-cms-fast` → `ops-claude-haiku-latest`: defaults in
  `src/lib/llm/client.ts` and `seo-agent/app/{config,llm_gateway,crews/config}.py`, hints, user guide, docs, tests.
- Migration `0046_litellm_alias_names.sql` (+ rollback) renames the stored values; `tests/migration-0046.test.ts`.
- Manual (owner): add both aliases in LiteLLM and to the team's and keys' models before releasing; companion pull
  requests in jithendar.com (`SEO_CREW_MODELS`) and moks-rag (key script, README).

## Reindex all posts runs as a flow with a detailed log (2026-11-26, owner request, D-107)

- **Agent** `seo-agent/app/flows/rag_reindex.py`: `rag_reindex_flow` "Hybrid RAG reindex", plan → index → remove →
  finish, one post at a time; stops and hands the rest to the background sync when rag-api is down; schedulable, not
  MCP. Registered in `SPECS`, `CRON_FLOWS`, `FLOW_INFO`, metrics; web app calls `rag_posts`, `rag_sync_post` (330 s),
  `rag_queue_posts` (`app/webapp.py`; the per-post call has no generic "web app" line of its own).
- **Web app** `src/lib/rag/callbacks.ts` + routes in `internal-server.ts`; `src/lib/rag/sync.ts`: `notIndexedBecause`,
  `syncPost` (shared by the job and the flow: chunks, unchanged, deleted, passes, ms), `ragSyncNow`, `ragReindexPlan`;
  `client.ts` returns rag-api's `unchanged` and `deleted`. Settings → Integrations → Hybrid RAG: the button starts the
  flow and opens its run page (jobs as before without the agent), the Sync card links the flow and its last run.
- Docs: RAG.md "Backfill", FLOWS.md trigger table, seo-agent README, D-107, user guide.
- Tests: agent `test_rag_reindex.py` (9: registry, off, counts, unchanged, the run log line by line and what stays out
  of stderr, rag-api down → hand-over, token refused, a refused post, state changes), contract, schedule rows;
  web `rag.test.ts` (+4: reasons, plan, sync now, the three callbacks and their codes).

## One Settings area and admin layout fixes (2026-11-26, owner brief, D-106)

- **Settings** (`/admin/settings`): every setting in one place, 13 categories, 42 sections, a search over section names
  and the field labels of the guide's settings reference. `/admin/settings/<category>?section=<id>`: categories beside
  the form from `xl` (sticky, scrolls on its own only when taller than the window), a Category select and wrapping
  section buttons below `xl`; breadcrumbs; unsaved-changes guard shared with Appearance (`UnsavedChangesBoundary`).
  Registry `src/lib/settings-areas.ts`; sections `src/app/admin/settings/sections/`; nav `components/admin/SettingsHub.tsx`,
  overview `components/admin/SettingsDirectory.tsx`, `SettingsParts.tsx` (section heading, see-also, "settings are in…").
- **Moved, not changed**: Integrations, Media & storage, Email, AI & SEO → Settings, and the settings cards of Users,
  Cache, Payments, Bookings, Invoices, Practice, Promotion, Backups, Configuration, Content sources (D-106 lists them).
  Old addresses redirect (`movedTo`). Menu: Settings = All settings + categories (agent-only ones while it is set up);
  AI & SEO → Settings and MCP entries removed; "Appearance & settings" is "Appearance" (menu, admin bar, page title).
- **Layout, every admin page**: `overflow-wrap: anywhere` in the admin (tables keep `break-word` and scroll in their
  frame), `fieldset { min-width: 0 }`, buttons wrap their label instead of overflowing from `sm` up, status pills in
  sentence case, the ML overrides row and select can shrink. Measured with a Playwright sweep of every admin route at
  1440/1280/1024/768/390/320 px: before, 5 views scrolled sideways (dashboard checklist, Media storage and Cache at
  320, Practice at 320, Database at 768); after, none (see the PR).
- Links to settings across the admin, site health, dashboard, reports, the agent's budget messages and the MCP
  documentation URL point at the new sections. User guide: new Settings entry, entries and FAQs updated, settings
  reference areas are "Settings → <category>".
- Tests: `settings-area` (new, 15: registry, every section drawn through the page, gating, one home per form, every
  settings link valid, redirects), `settings-sections` (hub), `settings-layout`, `seo-settings-ui`, `admin-nav`,
  `user-guide`, `runtime-settings-pages`, `health-checks`, `crewai-catalog-ui`, `seo-old-urls`, `seo-intel-ui`,
  `llm-budget` updated. Results in the PR.

## Hybrid RAG: published posts synced to moks-rag's cms_content (2026-11-26, owner brief, D-104)

- **Client** `src/lib/rag/client.ts`: `POST /ingest`, `DELETE /documents/{doc_id}?collection=`, `POST /query`
  (`include_answer: false`), Bearer token + `X-Service-Name`, 10 s timeout per attempt, 2 retries (0.5 s, 1 s) on
  timeouts, network errors and 5xx; 4xx fails at once. **Sync** `src/lib/rag/sync.ts`: `rag_sync` jobs (Postgres
  queue, 8 attempts) queued by `afterChange` in `lib/posts.ts`, permanent delete, category rename and tag
  rename/delete; the job reads the post and ingests it (readers can see it) or deletes `collection:slug`. Members-only
  posts send their free preview; noindex posts are removed. A pod pauses sync jobs for a minute after rag-api failed.
- **Admin → Integrations → Hybrid RAG** (`?section=rag`): runtime settings `RAG_API_URL`, `RAG_BEARER_TOKEN` (secret),
  `RAG_COLLECTION`, `RAG_SERVICE_NAME`; sync status (7 days, last failure); **Reindex all posts** (the backfill: every
  post queued, non-published ones removed); **Test search** (`searchPublished`, status `published`). Off without a token.
- Docs: `docs/RAG.md` (new), `docs/DEPLOYMENT.md`, `.env.example`, D-104; user guide (Integrations entry, settings
  reference `integrations-rag`). Deployment side: jithendar.com (env, Secret `jithendar-com-rag`, NetworkPolicy egress
  to `rag/rag-api:8000`).
- Tests: `tests/rag.test.ts` (22: client headers/retry/timeout/no-retry, publish, update, unpublish, trash, delete,
  rename, noindex, members-only, rag-api down then back, 401 permanent, dedupe while running, tag rename, reindex,
  search). Ran: typecheck, lint (0 errors), full vitest (see the PR). `next build` not run (worktree with linked
  node_modules; CI builds).
- Manual: create Secret `jithendar-com-rag` from rag-api's token, restart the site, then Reindex all posts once.

## Reports: CrewAI console reports, SEO-AI report email (2026-11-24, owner brief, D-102)

- **CrewAI console → Reports** (`/admin/crewai/reports`, new, `[id]`): reports on any dates (presets or custom, IST,
  compared with the period before) for one, several or all of 15 categories, narrowed to crews, flows and sources;
  library with search and filters; viewer with progress, findings, root causes, fixes, recommendations, action plan,
  charts, tables, costs, sources and email history; downloads (PDF, HTML, JSON, CSV) through 5-minute signed links;
  retry, cancel, generate again, edit and generate, delete with confirmation.
- **SEO-AI reports** (`/admin/reports`): one list of briefings and console reports; Generate and email; Email… with
  recipients, attach or link and a preview; email history (queued, sent, retried, failed).
- Migration **0043** (seo_reports columns, partial unique index, seo_report_deliveries) + rollback. Jobs `report`,
  `report_email`; retention deletes expired reports. Agent callbacks `/site-reports/{id}/data|analysis|pdf|notify`.
  Settings → Reports: subject, intro, attach, largest PDF, link hours, keep days. `sendRichMail` (HTML, attachments).
- Agent side: moks-seo-agent report_flow with `report_id` (site analyst, evidence check, ReportLab PDF). Merge and
  deploy the agent first; until then a report completes without the AI part and PDF and says why.
- Tests: `reports` (23), `reports-api` (3), `seo-intel-sync` and `seo-intel-ui` updated. Ran: lint, typecheck, full
  vitest, build (results in the PR).
- Manual: none required to deploy; reports need R2 (files) and email (sending) configured, which this site may lack
  (production logs on 2026-11-24 show "email is not configured").

## Site health: content flows were "down", the editorial calendar "degraded" (2026-11-24, fix)

- **Content flows: down** was this check's own bug: it read `news_runs.created_at`, a column the table does not have,
  so every check failed and `timed()` reported "down". It reads `started_at` now (`contentFlowsProbe`) and also says
  what the last 72 hours wrote; it is degraded when every recent content flow run selected nothing from the stories it
  scored (production 2026-11-22…24: 28–39 scored, 0 selected, all "off-topic"; the agent side is moks-seo-agent #35).
- **Editorial calendar: degraded** was three items past their dates: two whose posts were deleted (11-11, 11-18) but
  kept the stored status drafting / in_review, one written draft without its description (cannot be scheduled). The
  reconcile now sets an item with no post back to `approved` (planned); the check (`calendarProbe`) says what each
  late item needs and links to `/admin/calendar?due=past`. The calendar marks late items ("date passed"), counts them
  in a note with Show them, has a Date filter (Past their date), and opens on this month and week in IST (it used the
  UTC date: wrong between 00:00 and 05:30 IST).
- A draft that fails validation (often incomplete on purpose) is logged once at debug instead of "invalid post skipped"
  at error level on every request; scheduled and published posts still log an error, once per post and problem.
- Tests: `health-checks` (+3, against the migrated schema), `seo-intel-cms` (+2), `content-invalid-posts` (new). Ran:
  lint, typecheck, full vitest (1504 passed; `site-files` run alone without SITE_CONFIG_DIR, 5 passed), build.
- Manual: none. The two orphaned items are repaired on the next calendar load; the three late items still need a
  person (new date, finish the LLMOps draft's description, or delete).

## Flows and crews only: crew jobs are content flows, one Runs list (2026-11-23, owner request, D-99)

- AI & SEO → **Flows** is the one list: Content flows (the crew jobs: switch "Content flows on", drafts today, month
  cost, Run now / Dry run / Pause / Clone; editor `/admin/crewai/flows/content/<id>`), Custom flows (with their
  schedules) and Built-in flows; chips narrow it (`?kind=content|custom|builtin`). **Schedules** (the system jobs) is
  `/admin/crewai/schedules` again, linked from Flows.
- **Runs** is the one list: a content flow's run shows under its name with what it drafted; `?content=<id>` lists one
  content flow's runs; a run's page adds the content panel (timeline, articles, candidates, Retry failed drafts /
  Rerun flow). Console tabs: Overview, Flows, Runs, Crews; menu heading "Flows & crews".
- Old `/admin/crewai/jobs/*` and `/admin/news/*` addresses redirect. Emails link to `/admin/crewai/runs/<id>`.
- Agent (moks-seo-agent #32): MCP `list_content_flows`, `get_content_flow`, `run_content_flow`; selection reasons,
  quality gates and budget errors say "content flow".
- Unchanged: tables, API routes, flow ids, metric and alert names. Migration 0040 rewords one schedule description.
- Docs: news/JOBS.md (now the content flows guide), RUNBOOK, MANUAL_SETUP, ARCHITECTURE, COSTS, ML, IMAGES, SOURCES,
  QUALITY_GATES, ADMIN_MENU, DECISIONS D-99; the in-app guide changed with #190.

## AI & SEO settings reorganised: LLM and MCP sections merged, four headings (2026-11-23, owner request)

- **LLM providers & budget** (`?section=llm`, `sections/llm.tsx`) is one section: the LLM budget card on top, the
  providers & models card under it, this site's LLM usage at the bottom. It replaces `llm-providers` and `llm-budget`.
- **MCP** (`?section=mcp`) is one section: what a client can and cannot do, the two servers and how to connect Claude,
  Connected clients with Revoke, then the agent's MCP server settings. It replaces `mcp` + `mcp-access`.
- The section list has four headings (`SettingsSection.group`, `groupSections`; an `<optgroup>` on a phone): SEO
  agent (Overview, Agent limits, Run history), Models & AI (LLM providers & budget, AI & drafts, ML & retrieval),
  Assistants (Ask the Blog, MCP), SEO (Data sources, Schedules, Scoring & rules, Content & links, Crawler, Reports).
  Pages without groups (Appearance, Integrations, Storage, Email) look as before.
- Old ids still work: `?section=llm-budget|llm-providers|mcp-access` redirect to the merged section, keeping the rest
  of the query (`&scope=day`) and scrolling to the card (`sections/paths.ts` `aliasTarget`); `/admin/automation/mcp`
  opens Connected clients. Every link in the app, the menu item (now "MCP"), System status, the guide and docs point
  at the new ids.
- Fixed on the way (found reviewing the owner's screenshots): the budget card still said "the news desk"; the drafts
  card's title promised a budget field that no longer exists; the Schedules area said the agent's "CronJobs" own the
  flow jobs (they are system jobs on the one dispatcher since #154/#182); the guide said AI & drafts has "its monthly
  budget". The user guide's settings reference links each SEO area to its own section.
- Guide: `src/lib/user-guide.ts` (AI & SEO settings guide rewritten by heading, MCP guide, FAQs), the settings
  reference (`user-guide-settings.ts`, area "AI & SEO settings"), diagram `mcp-access` re-exported.
- Tests: `tests/seo-settings-ui.test.tsx` (+2: headings, aliases, the merged sections' cards), `settings-layout`,
  `llm-budget`, `admin-nav` updated. Ran: those + guide, health, LLM, MCP and agent-settings files (15 files, all
  pass), `tsc --noEmit`, eslint on the changed files.

## Crew jobs: no Newsroom, WordPress-style menu, sectioned settings, content jobs, builder (2026-11-21, owner request)

- The news agent split was reversed (moks-seo-agent #25, moks-cms #178, jithendar.com #16, k8s-deployments #29): the
  news desk runs in the seo-agent again.
- No Newsroom: AI & SEO → Jobs (content jobs and system jobs, #179/#182), Content sources, Topics, Profiles &
  playground, Content analytics with filters (#184, #185); the news settings moved to the pages that own them.
- The menu follows WordPress's order (#179); every settings page has Settings → General's sectioned layout (#181).
- A job writes any content (#183, agent #27): news stories or blog articles, from content sources and/or content
  ideas (the Editorial crew), with its own quality gates. The one dispatcher starts jobs within a minute (agent #26).
- Custom crews and custom flows are made in the admin (#186, agent #29): allowlisted tools, no publishing step.

## CrewAI console: totals without the housekeeping tick, health over 7 days, tab title (2026-11-23, owner screenshot)

Found reviewing the owner's screenshot of /admin/crewai:
- The 15-minute **Crew jobs housekeeping** tick (`news_dispatch_flow`, ~96 runs a day at 0.1 s) made up ~85% of the
  runs, so the cards read "Median run time 0.1s", "97% success" and "102 runs in 24 h" while the crews' own runs
  failed far more often. The four totals and Runs per day now leave out `BACKGROUND_FLOWS` (`lib/crewai/flows.ts`) and
  say so under the cards with the count; the flow stays under Flows, Flow runs and Recent failures.
- A flow's **Health** was over its last ten runs, so "Healthy · 100%" sat next to "663 (2 failed)". It is now over the
  finished runs of the same 7 days (`healthOf`, falling back to the last ten when none), and `percent()` never rounds
  up to 100% with a failure (661/663 = 99.7%) or down to 0% with a success.
- The browser tab said "Overview · Admin": the layout's title template does not apply at its own level. It now says
  "CrewAI console · Admin".
- The flow group "News desk" is "Crew jobs" (labels only), and the housekeeping flow's description says what it does:
  gauges on every run, the clean-up once a day between 03:00 and 03:15 UTC.
- Tests: `tests/crewai-console.test.ts` +2 (totals and health with ticks seeded, the tab title, percent edges). Ran the
  crew/news/jobs test files (13 files, 126 tests, all pass), `tsc --noEmit`, eslint on the changed files.

## Admin settings plan, P6 (first part): System status rows link to the right section (2026-11-21, owner request)

- `src/lib/health.ts`: "Claude (AI drafting)" links to AI & SEO → Settings → LLM providers & models; "News desk" to
  its switch; "Payments (Razorpay)" to `/admin/payments` (it was listed as a deployment setting).
- New row **LLM budget** (SEO & AI): degraded when no daily or monthly limit is saved, or when the monthly limit is
  reached; links to the LLM budget section. With the agent unreachable it says so.
- **Not done yet in P6:** the practice settings page and AI hints on the shared LLM set-up, start-up settings with
  "restart pending", and the Configuration tab.
- Tests: `tests/health-checks.test.ts` already checks that every linked page exists; not changed. **Nothing was run.**

## Admin settings plan, P5 (first part): the news desk switch is in the admin (2026-11-21, owner request)

- Newsroom → Settings has one switch, "News desk on". The rule (`newsDeskState` in `src/lib/news/schema.ts`, the same
  in the seo-agent's `app/news/config.py`): `NEWS_DESK_ENABLED=false` in the deployment forces the desk off; else the
  admin's switch decides once saved; never saved, `NEWS_DESK_ENABLED=true` keeps the desk on as before. So this
  release changes nothing until someone saves the settings. The old "Paused" box is gone from the form (a saved
  pause is still honoured, and a save clears it).
- The banner on every Newsroom page, the health check and the "start a flow" guard use the same state and say who
  decided it.
- **Manual step, not done:** remove `NEWS_DESK_ENABLED` from the ConfigMaps (a jithendar.com change the owner
  applies). Until then nothing breaks: `true` keeps working as today.
- **News LLM caps removed** (second part): the seo-agent no longer enforces the global or per-job news LLM caps; the
  one LLM budget does. The fields are gone from Newsroom → Settings and the job editor's Budget tab (the keys stay
  in the schemas so saved rows still load). Image caps are unchanged. `docs/news/COSTS.md` is **not** updated yet.
- **Not done yet in P5:** default sources seeded disabled, topics review, the sectioned
  Newsroom settings, docs under `docs/news/`.
- Tests: `tests/news-desk-switch.test.ts` (new, 4). **Nothing was run** in the session.

## Admin settings plan, P3 (web app, first part): Retrieval, Embeddings and MCP settings (2026-11-21, owner request)

- AI & SEO → Settings → ML & retrieval now also shows the SEO agent's groups **Retrieval** and **Embeddings**; MCP
  shows its group **MCP servers** (the generic `AgentSettingsGroup`, no new component). An agent from before these
  groups says "needs a newer seo-agent" in each card.
- User guide: the settings reference says what each group holds and what applies at once or on restart.
- **Known gap:** this web app still reads `PUBLIC_MCP_ENABLED` / `ADMIN_MCP_ENABLED` from its own environment
  (`src/lib/seo-agent/config.ts`) to decide whether to route `/mcp/*` to the agent. Switching a server **on** in the
  agent's settings does not open the route here until that variable is also set; switching it **off** works at once
  (the agent answers 503).
- **Not done yet in P3:** the guarded embeddings provider/model change with re-embed, the model registry on
  /admin/models (activate, roll back, train now), per-tool MCP switches, the connections page with tokens and a call
  log, and the SEO ML training thresholds as settings.
- Tests: none added here (the cards are the existing component). **Nothing was run** in the session.

## Admin settings plan, P2 part B (web app, first half): LLM providers & models section (2026-11-21, owner request)

Thin client of the seo-agent's `GET/PUT /llm-providers` and `GET /llm-models` (moks-seo-agent branch
`feat/llm-provider-catalog`). With an agent from before that change the section says "needs a newer seo-agent".

- AI & SEO → Settings → LLM providers & models (`sections/llm-providers.tsx`, `components/seo/LlmProvidersCard.tsx`)
  replaces the placeholder: one form per provider (name, on/off, status pills, endpoint fields for its kind, a
  **write-only** API key with "remove the saved key"), its models (id, label, on/off, prices per million tokens,
  free, capabilities, cache prices and limits) and "Add a provider" from the agent's catalog. Saved one provider at
  a time. An empty price stays empty: nothing is preset.
- `src/lib/llm-providers-view.ts`, `GET/PUT /api/admin/seo/llm-providers`, `GET /api/admin/seo/llm-models` (admins
  only). Audit action `seo.llm_provider.update` records names only: whether the key was set, removed or left, never
  the key.
- `components/seo/ModelPicker.tsx`: a reusable picker of the models that are switched on (value
  `<provider id>/<model id>`), for the model-for-each-job table and later parts of the plan. Not used by a page yet.
- **Not in this change:** "Test", "Fetch models" and the "Model for each job" table (the agent does not have them
  yet). Every job still calls Anthropic; the section says so.
- User guide: the settings reference line for this section.
- Tests: `tests/llm-providers.test.ts` (new, 10). **Nothing was run** in the session (no `node_modules`); the new
  files only passed a syntax-level `tsc` without the project's packages. Not viewed in a browser.

## Admin settings plan, P2 part A (web app, second half): this app's own LLM calls on the one budget (2026-11-21, owner request)

- New `src/lib/seo-intel/llm-gate.ts`: before an LLM call this app makes itself, hold the call's upper bound against
  the one budget (seo-agent `POST /llm-budget/reserve`), and let go after the usage row is written (`/settle`).
  Used by `claudeJson` (drafts on the legacy path, keyword intents), `submitBatch` (weekly batch) and AI visibility.
- When the budget cannot be asked: no seo-agent set up → the call is allowed (there is no budget anywhere); an agent
  older than the one budget (404/405) → allowed, with a warning in the log; an agent that is set up but does not
  answer → **refused**.
- Removed: this app's own monthly cap (`drafts.monthlyBudgetUsd`, `SEO_LLM_MONTHLY_BUDGET_USD`, the $15 default) and
  AI visibility's own cap (`aiVisibility.monthlyBudgetUsd`). Saved settings that still hold these keys load fine; the
  keys are dropped on the next save. DataForSEO keeps its own monthly cap (it is not an LLM).
- AI visibility now writes each answer's cost to `seo_llm_usage` (purpose `ai_visibility`), so it counts in the total.
  The Google AI Overview lookups (bought through DataForSEO, about $0.01 each) are counted there too.
- "LLM usage this month" is a usage figure only (no bar, no cap). The red banner on the AI & SEO pages now reads the
  one budget and shows when the daily or the monthly limit is used up; it gives up after 1.5 s so it never slows a page.
- User guide FAQ "How much does the SEO agent spend on AI?", `.env.example`, `docs/seo/COSTS.md`, `AI_VISIBILITY.md`
  and `OPERATIONS.md` say the same.
- Tests changed: `tests/seo-v2-drafts.test.ts` (budget refusal, hold then settle, config has no limit),
  `tests/seo-ai-visibility.test.ts` (stops at the refused call, usage row written), `tests/seo-v4-agent.test.ts`.
  **Nothing was run** in the session (no `node_modules`, no network for installs); CI is the first run.
- Needs seo-agent with moks-seo-agent #14 (already merged). With an older agent nothing is limited by this app.

## Admin settings plan, P2 part A (web app, first half): the one LLM budget section (2026-11-21, owner request)

Thin client of moks-seo-agent #14 (one budget for every provider, model and purpose; `GET/PUT /llm-budget`).

- AI & SEO → Settings → LLM budget (`sections/llm-budget.tsx`, `components/seo/LlmBudgetCard.tsx`): a Daily | Monthly
  switch (`&scope=day|month` in the address); the chosen period's spend, limit, what is left, a bar, the calls in
  flight, the month-end forecast (Monthly) and when it resets; **one** limit field for that period (empty = no
  limit); one line for the other period; read-only spend by provider, by model and by purpose; the limits that still
  apply on their own (Ask the Blog public usage limit, the news desk's caps, with links); and the earlier per-model
  and per-provider limits, read-only, when the agent still has any.
- `src/lib/llm-budget-view.ts`, `GET/PUT /api/admin/seo/llm-budget` (admins only; audit action
  `seo.llm_budget.update`). An unreachable agent, or one from before the one budget, is reported and nothing is
  editable.
- Removed: the per-model / per-provider card (`LlmBudgetsCard`), its "Feature caps" block, `llm-budgets-view.ts` and
  `/api/admin/seo/llm-budgets`.
- "Claude usage this month" is titled "LLM usage this month". A section's `render` now receives the address's query.
- **Not in this change** (P2 part A, items 3 and 4): this app still has its own monthly cap for its own Claude calls
  (`drafts` settings / `SEO_LLM_MONTHLY_BUDGET_USD` in `seo-intel/claude.ts`), which the LLM usage card shows, and AI
  visibility still has its own cap and does not reserve against the one budget. Both change what stops spending in
  this app and were left until CI runs again.
- Tests: `tests/llm-budget.test.ts` (new, 7; replaces `tests/llm-budgets.test.ts`). **Nothing was run**: no
  `node_modules` in the session, and GitHub Actions did not start (account billing). The new files were only checked
  for syntax with a bare `tsc`. Not opened in a browser.
- Manual: release and restart the seo-agent, then set the budget here. Until a budget is saved nothing limits the
  agent's LLM spend (nothing is preset; the old $15 monthly default is gone from the agent).

## Admin settings plan, P1 (part 3): the sectioned settings shell; AI & SEO settings in sections (2026-11-21, owner request)

This completes prompt P1 of the owner's plan in this repository.

- `src/components/admin/SettingsSections.tsx` (new): the section list + panel layout of Appearance & site settings as
  a shared component. Left list on a wide screen, a select on a narrow one, `?section=<id>` in the address, `#field`
  links that scroll to and focus the field, and an unsaved-changes guard (`useUnsavedChanges(dirty)`; leaving a
  section or the page asks first). Two modes: `onSelect` (sections kept in the browser, with `useSettingsSection`)
  and `basePath` (each section its own server render).
- Appearance (`AppearanceEditor.tsx`) uses it with the same markup and classes; its draft, preview, publish and
  history are untouched.
- `/admin/automation` is now "AI & SEO settings" (menu: AI & SEO → Settings; the address is unchanged). One file
  per section under `src/app/admin/(growth)/automation/sections/`, listed in `sections/index.ts`: overview,
  llm-providers (states what exists today), llm-budget, agent-limits, ask-the-blog, ml, mcp (summary and link), and
  one per area of the SEO settings (data, schedules, scoring, content, ai, crawler, reports, runs). Only the open
  section is rendered and loads data.
- Each SEO area saves only its own fields: `SettingsForm` takes `only`, sends that area's sections with
  `only: [...]`, and `saveSeoSettings` lays them over the stored document before validating (`documentToSave`).
  Without `only` the API takes the whole document as before. **No setting's value or meaning changed.**
- Old links: `/admin/automation` opens Overview; an old `#tab-<id>` link is sent on to `?section=<id>`. System
  status, the SEO setup checklist and the CrewAI console link to the exact section.
- Renamed in the interface: "Automation & AI" → "AI & SEO settings". Left as it is: the settings reference in the
  user guide still groups these under the area name "Automation & AI" (`user-guide-settings.ts`, `GuideBrowser`),
  and code comments.
- Tests: `tests/settings-sections.test.tsx` (new, 9), `tests/seo-settings-ui.test.tsx` (page and form tests rewritten,
  single-area save and section registry added). lint, typecheck, test and build were not run locally (no
  `node_modules`); CI on the pull request runs them. **Not opened in a browser.**
- No migration, no new dependency, no new environment variable.

## Admin settings plan, P1 (part 2): one "AI & SEO" menu entry (2026-11-21, owner request)

- `src/lib/admin-menu.ts`: groups `ai` ("AI room") and `insights` ("SEO & insights") are one group, `ai`, labelled
  "AI & SEO", with sub-headings Agent, Models & data, Traffic, Content, Authority & health, Settings. Automation & AI
  is named "Settings" in the menu (the page and its address are unchanged). Newsroom (Desk, Setup, Insights,
  Settings) and System (Status, Data, Records) have sub-headings. **No URL changed** (PD-12).
- `arrangeMenu`: a sub-heading is drawn above the first page a person can see under it, so it is not lost when the
  page that declares it is hidden from them (before, a heading belonged to one page only).
- `tests/admin-nav.test.tsx` updated for the merged group; `docs/ADMIN_MENU.md` (with a before → now table) and the
  user guide's menu entries updated.
- lint, typecheck, test and build were not run locally (no `node_modules`); CI on the pull request runs them. Not
  opened in a browser.
- Still to do for P1: the shared sectioned settings shell and Automation & AI split into sections.

## Admin settings plan, P1 (part 1): the SEO agent's own settings in the admin (2026-11-20, owner request)

Owner's plan "Admin settings overhaul" (2026-11-20), prompt P1. The agent half is merged (moks-seo-agent #13: table
`seo_agent_settings`, registry, `GET /admin-settings`, `PUT /admin-settings/{group}`, first group "Agent limits").
This is the web app's thin client for it. The rest of P1 (the merged "AI & SEO" menu group, the shared sectioned
settings shell and Automation & AI split into sections) is **not** in this change.

- `src/lib/seo-agent/client.ts`: `getAgentSettings`, `putAgentSettings` and their types.
- `src/lib/seo-agent/settings-client.ts`: `loadAgentSettings()`; an agent that is unreachable, or too old to have the
  route (404), is reported as such and nothing is editable.
- `src/app/api/admin/seo/agent-settings/route.ts` (GET) and `[group]/route.ts` (PUT): admins only, same-origin,
  rate-limited (`seoRoute`). Only the shape is checked here; the agent owns the rules and its 422 issues are passed
  on. Audit action `seo.agent_settings.update` records the field names saved and cleared, never a value (a value may
  be a secret).
- `src/components/seo/AgentSettingsGroup.tsx`: draws one group from the agent's schema (text, whole number, number,
  on/off, choice, list, write-only secret; unit and range; "Applies now" / "Applies after restart"; source chip
  Admin / Deployment / Default; "Use the deployment's value or the default"; restart-pending banner). Sends only the
  fields that changed; an emptied field is sent as null, which clears it in the agent.
- Automation & AI shows the "Agent limits" group after LLM budgets. Nothing else on the page changed.
- User guide: the Automation & AI guide describes Agent limits (rule 16).
- Tests: `tests/agent-settings.test.ts` (10). **lint, typecheck, test and build were not run locally** (no
  `node_modules` in the session that made this change); CI on the pull request is their first run. Not opened in a
  browser.
- No migration, no new dependency, no new environment variable in this app.
- Manual: release and restart the seo-agent (it runs `:latest`; nothing restarts on its own). Until then the card
  says "needs a newer seo-agent". `SEO_AGENT_SETTINGS_KEY` in the seo-agent Secret is needed only once a group has a
  secret field (none yet).
- Open: the agent's documentation allowlist has a second copy in `src/lib/seo-agent/config.ts` ("keep equal"); a list
  saved in the agent does not change this app's copy.

## Cloudflare purging and purge on publish (2026-11-20, owner request)

Owner: "clear cloudflare cache custom purge purge everything" and "enable setting for delete cache for homepage for
each update and publish article news pages and all". Builds on the admin bar (#160).

- **Settings:** Admin → Cache → Cloudflare settings (runtime-settings group `cloudflare`, `page: "/admin/cache"`, under
  the Cloudflare card; #159 moved every group onto its page): `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_API_TOKEN` (sealed; permission
  Zone → Cache Purge → Purge), `CLOUDFLARE_PURGE_ON_PUBLISH` (related = default, everything, off). Nothing reaches
  Cloudflare until a zone ID and token are saved.
- **Client** (`src/lib/cloudflare.ts`): purge everything / files / prefixes / hosts / tags in batches of 100, stops at
  the first refusal with Cloudflare's message (rate limit, token permission, zone), connection test (token verify, then
  the zone and plan when the token may read it, checked against the site's host). The token never leaves the server.
- **Purge on publish** (`src/lib/cdn-purge.ts`), on by default as asked: a visible change to a post, news story or
  project purges it and every page that lists it (home, listing pages, feeds, category, tags, author, sitemaps, search
  index, llms.txt); Admin → Pages changes purge the page and the home page; Appearance publish and category/tag changes
  purge everything. Collected for 3 s (after the cache bus has cleared the other replicas) and sent in the background
  from the replica that made the change. Hooks: `posts.ts afterChange` (covers publish, update, scheduled go-live,
  unpublish, trash, restore, SEO and news drafts), `site-pages.ts`, `site-config/store.ts`, `taxonomy-admin.ts`.
- **Admin:** Purge this page and Purge all caches also purge Cloudflare; the bar adds "Cloudflare: purge everything"
  and "custom purge…"; Admin → Cache has a Cloudflare card (zone, policy, last purge on publish, Test connection,
  Purge everything, Custom purge). All audit-logged (`cache.cloudflare.*`). `.env.example`, user guide, CONTENT_MODEL.md.
- Tests: `tests/cloudflare.test.ts` (11: batching, refusals, unreachable API, connection test, custom-purge parsing,
  related paths, policy, queue → one URL purge, everything). Ran locally: lint, tsc, full vitest (pass; `site-files`
  needs `SITE_CONFIG_DIR` unset), `npm run build`, `e2e/admin-bar.spec.ts` (4 passed). Not run against a real
  Cloudflare zone: no token here.
- **Manual steps:** create the API token (Zone → Cache Purge → Purge, this zone; optionally Zone → Zone → Read), save it
  and the zone ID in Admin → Cache → Cloudflare settings, press Admin → Cache → Test connection. Recommended in the
  Cloudflare dashboard: Caching → Configuration → Browser Cache TTL = "Respect Existing Headers" (it currently adds
  `max-age=3600` to HTML, so browsers keep a page an hour whatever is purged).

## Admin bar and Admin → Cache (2026-11-20, owner request)

Owner: "need admin menu for moks-cms always on top like wordpress … clear cache and clear cloudflare cache custom
purge purge everything and many admin options site wide … enable cache setting take recommendations w3 total cache".
This is the first of the planned changes: the bar and the site's own caches. Cloudflare purging (credentials, purge
everything / custom purge, purge on publish) and the W3 Total Cache-style settings come in follow-up pull requests.

- **Admin bar** (`src/components/admin-bar/AdminBar.tsx`, `src/lib/admin-bar.ts`, `GET /api/admin/bar`): fixed at the
  top of every page for staff, public site and admin. Dashboard / Visit site, New, the page's own Edit or View link
  (`barTarget` + `contextLinks`; authors only for their own posts), Comments / Messages / Review queue counts, Cache
  (admins; demo sees it disabled), and the account menu with Hide/Show toolbar on the site and Sign out. Drawn in the
  browser only, so cached HTML stays the same for everyone; a hint cookie `moks-adminbar` and a head script reserve its
  space before the first paint. Sticky elements offset by the new `--spacing-chrome` (header + `--adminbar-h`).
- **Cache controls** (`src/lib/cache-admin.ts`, `POST /api/admin/cache`, page `/admin/cache` under System): purge one
  page, clear the page cache, reload content & settings, purge all, on every replica; audit-logged as `cache.*`.
  The cache bus gained `{kind: "page", path?}` (`broadcastPagePurge`); `dropCachedPath` in `page-cache.ts` removes the
  entry whose Next route-cache key ends in `/$<path>` and refuses to store a render of it already in flight.
- User guide: "The admin bar", "Cache", FAQ "I changed something but the site still shows the old version".
  Docs: ADMIN_MENU.md (the bar), CONTENT_MODEL.md (clearing by hand).
- Tests: `tests/admin-bar.test.ts` (targets, paths, cookie, head script in a VM, per-path purge), two cache-bus tests
  (page messages; refused paths), `e2e/admin-bar.spec.ts` (readers never get it; staff on desktop and phone: no jump,
  bar above the sticky header, Purge this page, hide/show).
- Ran locally: `npm run lint` (pass), `tsc --noEmit` (pass), full vitest (pass; `site-files.test.ts` needs
  `SITE_CONFIG_DIR` unset, as before), `npm run build` (pass), Playwright `e2e/admin-bar.spec.ts` against the
  production build with a seeded PGlite (4 passed, desktop and mobile).
- Manual steps: none.

## Advanced settings moved onto the pages they configure (2026-11-20, owner request)

Owner: "moks cms setting advance settings move to each page remove advance settings one place."

- No Advanced settings page or menu entry any more. Each group in `src/lib/runtime-settings.ts` has a `page`, and
  `src/components/admin/RuntimeSettings.tsx` (one shared form, save action in `src/app/admin/_actions/runtime-settings.ts`)
  draws it there:
  - **Integrations**: Human verification (Turnstile) after Social sign-in; Search engine verification and Analytics,
    ads and consent after IndexNow; Image generation limits and Video generation after Gemini. Jump links at the top.
  - **Bookings**: Cal.com bookings (webhook secret) at the end; the "not connected" note links to it.
  - **Payments**: Razorpay payments (keys + webhook secret, also used by invoices) at the end.
  - **Storage**: Video destinations, under Media storage.
  - **Users**: Members-only articles and Profile pictures at the end.
- Storage, values, validation, encryption and the audit entry (`integrations.runtime`) are unchanged: nothing to migrate.
- `/admin/advanced` redirects to Integrations for old bookmarks. Every link and message that named Advanced settings
  now names the page (dashboard and System status Turnstile links → `/admin/integrations#turnstile`, invoices and
  Hire me → `/admin/payments#razorpay`, video errors → Storage / Integrations, the post editor's members hint → Users).
- `flash()` keeps a `#anchor` after the query, so a save scrolls back to its form (the old page put `?ok=` inside the
  fragment, so its confirmation never showed).
- User guide: the Advanced settings entry is gone; Integrations, Storage, Users and Messages/bookings/payments describe
  the moved sections; the settings reference lists each group under its page's area (`RUNTIME_SETTINGS_AREA`).
- Tests: `tests/runtime-settings-pages.test.tsx` (pages, rendering without secrets, save returns to page#group);
  `tests/user-guide.test.ts` checks every group is rendered by its page and nothing links to Advanced settings; `tests/health-checks.test.ts`
  ignores a `#anchor` when it checks that a System status link is a real page. Ran locally: tsc, eslint on the changed
  files, the whole vitest suite (all pass; site-files needs SITE_CONFIG_DIR unset). `next build` not run locally.

## CrewAI console, phases 2–3: schedules, Run with parameters, crew versions and Test run, import / export (2026-11-19, owner request)

Owner: "Replace the 15 CronJobs with one dispatcher and schedules stored in the database – Run with parameters from the
UI – a crew editor with versioned prompts and a test-run button, like Jenkins Replay. and enable import export of
configurations." Decision record **D-98**; FLOWS.md "Scheduling", CREWS.md "Configuration versions and Test run".
Works with moks-tech/moks-seo-agent (dispatcher, crew configuration, crew_test_flow) and moks-tech/jithendar.com (one
dispatcher CronJob instead of fifteen).

- Migration 0037 (rollback in `src/db/rollback/`): `seo_flow_schedules` with the fifteen built-in schedules the
  CronJobs ran (same times, UTC), `seo_crew_configs` (versions, one active per crew).
- Pages: CrewAI console → **Flows** (every flow, its schedules and last run, Run with parameters) and a flow page
  (parameters, schedules, crews, run history); **Schedules** (new, edit with a live next-runs preview, pause/resume,
  run now, reset built-ins, delete own; last start and its error); **Crews** and a crew page (agents, tasks, word diff
  against the defaults, Check, Save as new version / Save and activate, Test run on a chosen earlier run, versions with
  Activate and Use the code's defaults); **Import / export**. Run page: "Replay with edited prompts" on runs that used a
  crew, and a test run's output with "Save as new version".
- API: `POST /api/admin/crewai/flows/[name]`, `GET|POST /api/admin/crewai/schedules`, `PATCH|DELETE|POST
  /api/admin/crewai/schedules/[id]`, `GET|POST /api/admin/crewai/crews/[crew]`, `GET|POST /api/admin/crewai/config`; all
  admin only, audit-logged. Callback `GET /internal/seo-agent/crew-configs`.
- `lib/news/cron.ts nextFire` (skips days and hours that cannot match: a monthly schedule costs a few hundred checks).
  `Ago` also writes times to come ("in 3 h").
- User guide: four new entries (flows, schedules, crews, import / export) and a pointer in the console entry; admin
  menu entries for the four pages.
- Tests: `tests/crewai-console-config.test.ts` (12: migration, cron helpers, schedules API, Run with parameters, crew
  versions and Test run, import / export, pages). Ran locally: typecheck, eslint on the changed files, the whole vitest
  suite (all pass once `content/` is filled as CI does with `npm run site -- --copy`). `npm run build` not run locally.
- **Manual steps (in order):** release this (the web app applies 0037 when it starts) → release moks-seo-agent with
  `/schedules/dispatch` and restart deploy/seo-agent → in jithendar.com, delete the fifteen CronJobs
  (`kubectl -n jithendar delete cronjob -l app=seo-agent-trigger`) and apply `seo-agent-60-dispatcher.yaml`
  (`scripts/manifests.sh seo-agent | kubectl apply -f -`). With the agent's own database role, re-run
  `scripts/db-role.sql` from moks-seo-agent (select and five update columns on `seo_flow_schedules`).

## Phone layout, part 2: posts list and audit log (2026-11-18, owner request)

Follow-up to #152 (merged before its last commit, so the audit log fix is here).

- Posts list (`BulkPosts.tsx`, owner's screenshot "looking ugly"): the Post cell is wider (18rem, the table already
  scrolls sideways), the thumbnail sits at the top of the title instead of floating in the middle of five lines, the
  row actions fit on one line, and a cover that fails to load shows the grey placeholder instead of the browser's
  broken-image mark. Why those covers fail to load was not looked into here (see Open).
- Audit log: a long IPv6 address ran out of its cell over the Details column. It is now cut with an ellipsis like the
  client line under it (full address in the tooltip, and the link still filters by it); in the failed sign-ins table
  it wraps.
- lint, typecheck, test and build were not run locally (no `node_modules`); they run in CI on the pull request. Not
  checked in a browser. No admin page, setting or option changed, so the user guide is unchanged. No new dependency.
- Open: the draft posts in the screenshot have a cover URL that does not load in the admin list.

## Phone layout: no admin page wider than the screen (2026-11-18, owner request)

Owner (screenshot of Admin → Skills on a phone, page wider than the screen): "fix mobile view … check site wide ui ux".
Cause: the skill's tags were inline chips with no space between them, so the line could not break, inside a grid column
that grows to fit its content. The same patterns were then searched for in every `.tsx` file (a static pass; the pages
were not opened in a browser in this change).

- Skills (`SkillsManager.tsx`): tags wrap (`flex flex-wrap`), the one-column list is `minmax(0,1fr)`.
- `globals.css`: inside the admin shell a long word breaks instead of overflowing; `dd` may shrink below its longest
  word everywhere (definition values sit in grid columns).
- Definition lists with a bare `1fr` column now use `minmax(0,1fr)`: post insights, integrations, ML models, calendar
  item, new-article review, SEO agent card, practice workspace (details and test results); practice bar rows too.
- Tables with no sideways scroll now have one: Claude usage (2), ML weights proposal, ML models, recommendation
  evidence, health score, metric details, news run breakdown, news analytics trend, practice abuse, practice problems.
- `AddPromptForm`, `KeywordLinks`: the 16rem minimum width no longer applies on a screen narrower than that.
- Tests: `tests/mobile-overflow.test.ts` (4, static: tables have a scroll region, no margin-spaced chip rows in `dd`,
  no bare `1fr` in a `dl` grid, no bare `flex gap-N` row of buttons). lint, typecheck, test and build were not run locally (the session that made this change had no
  `node_modules` and no package registry access); they ran in CI on pull request #152.
- Button rows wrap (owner's second screenshot, Ask the Blog settings: "Reset text and limits to defaults" ran off the
  screen): `flex-wrap` on 18 rows of two or more buttons or links (Ask the Blog, SEO settings bar, calendar actions,
  run actions, log viewer, editor, news settings, backups, database, audit, appearance, media, practice).
- LanceDB tables list (third screenshot): the Columns cell keeps a readable width and the table scrolls sideways,
  instead of one word per line.
- Tables no longer squeeze a title or URL to two letters per line (fourth screenshot, Page insights): 16 cells that
  may break inside a word (`overflow-wrap: anywhere`) now have a minimum width (12rem; 14rem for the page or title
  column), so on a phone the table scrolls sideways and the text stays readable. Test guard added (5 tests).
- Long button labels wrap on a phone (fifth screenshot, Database → Maintenance: "Delete abandoned uploads …" was wider
  than the screen): the shared `buttonClass` (`components/ui/form.tsx`) is `whitespace-normal` with `max-w-full` below
  `sm` and one line from `sm` up, so every Button and button-styled link is covered. Database: the Size cell stays on one line.
- No admin page, setting or option changed, so the user guide is unchanged. No new dependency.
- Open: check on a real phone (Skills, ML models, Recommendations, Practice); a Playwright phone-viewport check that
  asserts `scrollWidth <= clientWidth` on every admin page would catch what a static scan cannot.

## CrewAI console, phase 1: runs and logs like GitHub Actions (2026-11-18, owner request)

Owner: "seo-agent crews and jobs can be managed from jithendar.com/admin/crewai, can see all run logs like github
actions … inspire from gh actions jenkins jobs". Decision record: docs/seo/DECISIONS.md **D-97**; how it works:
docs/seo/FLOWS.md "Run history (CrewAI console)". Needs moks-tech/moks-seo-agent's run history change (it writes the
steps, log and transcripts); without it the console lists runs with numbers, cost and errors only.

- Migration `0036_flow_run_history.sql` (rollback in `src/db/rollback/`): `seo_flow_runs.run_number` + numbering trigger,
  `seo_flow_run_steps`, `seo_flow_run_logs`, `seo_flow_run_calls`.
- `src/lib/crewai/` (new): `flows.ts` (names, groups, re-run rules), `format.ts`, `runs.ts` (list, detail, log, transcripts,
  overview, retention, the agent's settings callback).
- Pages `/admin/crewai` (overview: last 24 h and 7 days, running now, runs per day, flow health, recent failures),
  `/admin/crewai/runs` (filters in the URL, search by #N, ID, target, actor, error), `/admin/crewai/runs/[id]` (steps,
  errors, summary and artifacts, live log grouped by step with search, levels, timestamps, line links, download and
  transcripts, cost by agent and model, child runs, inputs and outputs, Re-run, Re-run with changed inputs, Cancel).
  Components in `src/components/crewai/`.
- API `GET|POST /api/admin/crewai/runs/[id]` (detail; rerun / cancel through the agent, audit-logged),
  `GET /api/admin/crewai/runs/[id]/logs` (SSE, JSON page, text download), `GET /api/admin/crewai/calls/[id]`; callback
  `GET /internal/seo-agent/run-history/settings`.
- Settings: new section **Run history** (transcripts on, logs 90 days, transcripts 14 days); the daily `retention` job
  deletes old lines and transcripts.
- Menu: AI room → CrewAI console, Flow runs. User guide entry `crewai-console`.
- Tests: `tests/crewai-console.test.ts` (15). No new dependency.
- Manual: if the agent connects with its own role, re-run moks-seo-agent `scripts/db-role.sql` after this migration.

## Promotion: Strategies (2026-11-18, owner request)

Owner: "improve content promotion, add different strategies to promote content". Details: docs/seo/PROMOTION.md
§ Strategies.

- `src/lib/seo-intel/promotion/strategies.ts` (new): `promotionPlan` (launch, evergreen reshare, refresh then reshare,
  syndication, community answers, internal links, newsletter digest) and `reopenForReshare`.
- `POST /api/admin/seo/promotion/reshare` (new). Refresh uses the existing `POST /api/admin/seo/drafts` with
  freshness and title/meta tasks.
- Promotion page: a Strategies tab, first and default, one card per strategy with its articles and action; the digest
  in a copy box (`CopyText.tsx`).
- User guide (promotion). Tests: `tests/promotion-strategies.test.ts` (2).
- No migration, no new dependency. Nothing is posted automatically.

## System status: every service, grouped, with its settings page; backups without a passphrase (2026-11-18, owner request)

## Agent skills for every crew, managed on AI room → Skills (2026-11-18, owner request)

Decision record: docs/seo/DECISIONS.md **D-96**; how it works: docs/seo/CREWS.md "Skills".

- Web app: migration `0035_agent_skills.sql` (`seo_agent_skills`; rollback in `src/db/rollback/`),
  `src/lib/seo-agent/skills.ts` (22 default skills covering all 16 crew agents, validation, create/edit/disable/reset/
  delete with audit, the agent's list), admin API `/api/admin/seo/skills` (+ `[id]`, `[id]/reset`), callback
  `GET /internal/seo-agent/skills`, page `/admin/automation/skills` (`SkillsManager`), menu entry under AI room, user
  guide entry. `calendarBrief` fills a missing intent from the ML intent model (`mlIntentFor` in `ml.ts`).
- seo-agent: `app/crews/skills.py` (fetch, per-agent selection by tags, activated CrewAI skills, run tags per crew),
  `run_crew`/`build_agents` give each agent its skills in the cached system prompt; the Editorial, Optimization,
  Report and News crews pass their run's tags. `HttpWebApp.agent_skills`.
- Tests: `tests/agent-skills.test.ts` (10, including the page render), `tests/admin-nav.test.tsx` (Skills in the AI room), seo-agent
  `tests/test_skills.py` (10) and the callback contract.
- No new dependency. The agent's database role is unchanged.

## Storage: Amazon S3 next to Cloudflare R2 (2026-11-18, owner request)

Owner: "make separate storage and email menus and add S3 bucket support" (the menus came in #130).

- `src/lib/storage.ts`: a `provider` (`r2` default, `s3`) and `region` on the stored and env configuration; AWS's
  regional endpoint (`https://s3.<region>.amazonaws.com`) with virtual-hosted requests, path-style kept for R2 and
  custom endpoints (S3-compatible services); `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`
  (`S3_ENDPOINT`, `S3_PUBLIC_BASE_URL` optional) from the deployment; `storageInput` is a union per provider. Settings
  saved before today have no provider and stay R2. Media, presigned uploads, site files, invoices and backups use the
  same S3 API, so nothing else changes.
- The SEO agent's LanceDB location (`lancedbStorage`) passes the real region, and no endpoint for plain S3.
- Admin → Settings → Storage: provider choice (`StorageForm.tsx`), region or account ID, S3 CORS note.
- User guide and settings reference updated. Tests: `tests/r2-config.test.ts` (S3 env, validation, old rows),
  `tests/seo-agent-lancedb-storage.test.ts` (S3 handoff).
- Not changed: the System status check's name ("Media storage (Cloudflare R2)") and the Backups card title, which
  #136 also edits; its detail line already names the provider.

## Media: Unused filter, unused notice, select all matching (2026-11-18, owner request)

Owner: "can filter unused media, select multiple media and delete media items". Bulk select and bulk delete existed
(page only); what was missing:

- **Usage filter** (Used or not / Unused / In use) on `/admin/media`, over all matching files (usage is computed from
  posts, pages and site settings, so the other filters run in SQL and usage after, then the page is cut).
- **Notice** with the number and size of unused files, linking to the filter.
- **Select all N matching** in bulk mode across pages (up to 200, one `deleteMediaMany`), and Clear selection.
- `mediaUsage` (`src/lib/media.ts`) is one pass over every post and page text (it scanned all texts once per file,
  fine for a page of 48, not for every file). Same result: each post or page naming a file counts once.
- User guide (media) updated. Test: `tests/pages-media.test.ts` (usage counting).

## Editorial calendar ideas added automatically from the AI, ML and Google Analytics (2026-11-18, owner request)

Decision record: docs/seo/DECISIONS.md **D-95**.

- `src/lib/seo-intel/calendar-auto.ts` (new), called from `recommendations.ts` after the Search Console and editorial
  suggestions: reader questions asked ≥ 2 times (Ask the Blog), Promotion ideas scoring ≥ 70, ML query clusters with
  ≥ 100 impressions in 28 days and no article, and Google Analytics follow-ups for the most engaging articles. At most 2
  per source a run, none while 12 automatic items are open; fingerprints keep a subject (and a deleted idea) from
  coming back; a failing source is skipped.
- Calendar Source filter: Search Console, ML query clusters, Google Analytics, AI (reader questions, Promotion),
  Editorial idea, Added by hand (`calendar.ts` `sourceOf`, calendar page).
- User guide (calendar) updated; `editorial.ts` header comment no longer mentions approving.
- Tests: `tests/calendar-auto.test.ts` (6: each source with its threshold, two per run, the open cap, a deleted idea
  not coming back, a failing source skipped).
- No migration, no new dependency.

## Editorial calendar: unscheduled, scheduled, published; Generate, Improve, Schedule; filters (2026-11-18, owner request)

Owner: no approve/drop, just unscheduled, scheduled and published; each item has Generate draft (checking for a draft,
then a published post, first) and Improve (reads the draft and improves it); scheduling publishes; an expand/collapse
button before each title; better filters. Decision record: docs/seo/DECISIONS.md **D-94**.

- **Phases and draft states** (`src/lib/seo-intel/calendar.ts`): phase = published / scheduled (has a date) /
  unscheduled; draft = none, outline, writing, failed, ready, scheduled, published. Every listing reconciles first:
  links to deleted or trashed posts are cleared (the reported "draft … not found"), an item without a post is linked to
  the one live post with its title, items follow their post to published. `patchSchema` has no status any more.
- **Delete** hides an item (`dropped`, fingerprint kept so suggestions do not return) and keeps its post.
- **Generate draft** reuses an outline post; **Improve** (`lib/seo-agent/orchestrate.ts`) unschedules a scheduled post,
  closes any open draft row, reserves a fresh one (snapshot = the current body, so the handoff writes only over it) and
  starts `new_article_flow` with the editor's instructions; `GET /calendar/{id}/brief` adds `currentDraft`. seo-agent:
  `crews/editorial.py` revises with REVISE_TASK when `currentDraft` is set (2 new tests in `tests/test_crews.py`).
- **Schedule** (`lib/seo-intel/calendar-schedule.ts`, migration `0034_calendar_schedule.sql`: `scheduled_by`,
  `schedule_note`): a person's Schedule calls `publishPost` with a future date in their name when the draft is written,
  has no fact-check errors and is valid; otherwise the date is kept with the reason. Unschedule/Delete/Improve return a
  scheduled post to draft. The "no automatic publishing" guard test pins its checks and its importers.
- **Routes:** `POST|DELETE /api/admin/seo/calendar/{id}/schedule`, `POST …/{id}/improve`, `DELETE …/{id}`; PATCH edits
  details only.
- **Page:** phase tabs with counts; filters (search, source, draft state, category, cluster, sort); month/week grid
  coloured by phase; collapsible cards (`CalendarItemCard.tsx`) with `CalendarActions.tsx` (Generate, Improve with
  instructions, Open draft, Schedule/Reschedule/Unschedule, link a post, Delete) and a note saying why a dated item's
  post is not scheduled yet.
- User guide (calendar, posts) updated.
- Commands (Node 26): `npm run lint` pass; `tsc --noEmit` pass; `vitest run` 1258 passed, 1 skipped
  (`tests/seo-intel-cms.test.ts`: 7 calendar tests + the guard); `next build` pass. seo-agent (uv, Python 3.13):
  `ruff check` pass, `mypy app` pass, `pytest` 438 passed, 22 skipped (no Postgres here), 7 failed: the same 7 ML
  ranking tests fail on untouched master on this Mac (LightGBM/scikit-learn numerics), so not this change. Checked in
  Chrome against a local build: tabs, filters, cards, schedule note, phone width without horizontal scroll.
- Manual step: none (migration runs at start).

## Admin menu: a submenu for every area, Newsroom and AI room apart, Storage and Email apart, stronger edges (2026-11-18, owner request)

The owner found the admin hard on the eyes (white on white, fields that looked like text) and the menu's groups
confusing (an "AI newsroom" holding the SEO agent, a "Storage & email" page).

- **Menu (`src/lib/admin-menu.ts`, `src/components/admin/AdminNav.tsx`):** every group opens a submenu, even one with
  a single page. Beside the page (from `md`, 768 px: tablets too, was `lg`) a group opens as a panel beside the sidebar
  on hover (closes 200 ms after the pointer leaves) or click, one at a time; nothing expands inside the sidebar. The
  group holding the current page is highlighted. Pinned pages stay listed. On a phone groups expand in place, as before.
- **Groups:** Dashboard, Posts, Editorial (calendar, review queue, promotion), Media, Pages, Newsroom (the news desk's
  seven pages), AI room (Automation & AI, ML models, LanceDB, MCP access), SEO & insights, Community (comments,
  messages, bookings), Billing, Practice, Appearance, Users, Settings (General, Integrations, Storage, Email, Advanced),
  System (System status, Backups, Database, Data sync, Audit log).
- **Email has its own page** (`/admin/email`; `EmailSettings.tsx` and `email-actions.ts` moved from `storage/`).
  `/admin/storage` is storage only. Every "Storage & email" mention points to the right one.
- **Edges:** inside the admin shell, `--line` is slate-300, `--line-strong` slate-400, the canvas slate-100 (dark mode:
  stronger translucent lines); cards have a light shadow. Editorial calendar fields have visible borders and labels.
- User guide (`src/lib/user-guide.ts`, `user-guide-settings.ts`, `GuideBrowser.tsx`) describes the new menu and pages.
- Tests: `tests/admin-nav.test.tsx` (21: panels on tablet/desktop, hover with delayed close, phone accordion, pins,
  narrow menu), `tests/seo-admin-css.test.ts` (the `md:` overrides), `tests/user-guide.test.ts`.
- Commands (Node 26): `eslint` on the changed files pass; `tsc --noEmit` pass; `vitest run` 1253 passed, 1 skipped;
  `next build` pass. Checked in Chrome (Playwright) against a local build with a throwaway PGlite database: desktop
  hover panel, tablet (820 px) panel, phone accordion, no horizontal scroll at 390 px.
- No new dependency. No migration.

## Posts pushed as MDX files through the API (2026-11-16, owner request, phase 2 of 3)

Second part of the request in the next entry. A site's CI could send a post only with `npm run push-post`, which
needs a checkout of this repository, Node and a YAML parser: the site repository has none of them since the split on
2026-11-16. The API now takes the file itself.

- **`PUT /api/v1/posts/by-path/<collection>/<slug>[.mdx]`** (scope `posts:draft` or `posts:write`): the body is the
  MDX file. The server parses the frontmatter and validates it with the editor's checks (`src/lib/post-files.ts`).
  A new slug becomes a **draft**; a draft or a post in review is updated; a published, scheduled, archived or trashed
  post is skipped. `?mode=create` never changes an existing post. `?live=1` with a `posts:write` key updates the
  content of a live post (never its status or date), as `push-post --update-live` does. Owner decision: CI pushes
  drafts only, so it holds a `posts:draft` key and does not use `live`.
- **Idempotent:** a post that already holds what the file says answers `unchanged` and nothing is written (no new
  revision). The comparison ignores jsonb key order and compares `updatedAt` as an instant.
- An author's key is kept to the author's own posts (`409` for a slug another author holds).
- `scripts/push-post.ts`: the hint for an image that is not on the site now names the images API.
- The "one push command" of the plan is a small script in the **site** repository (phase 3), because that is where
  it runs: it needs only an HTTP client. Nothing changes in how `push-post` works.
- Files: `src/lib/post-files.ts` (new), `src/app/api/v1/posts/by-path/[collection]/[slug]/route.ts` (new),
  `scripts/push-post.ts`, `src/app/admin/api-keys/page.tsx`, user guide (`src/lib/user-guide.ts`), `docs/EDITOR.md`.
- Tests: `tests/post-files.test.ts` (create, update, unchanged, create-only, live posts, trash, invalid files, keys
  and ownership, the comparison).
- No new dependency. No migration.
- Commands: **not run locally** (no `node_modules`, no package installs); `lint`, `typecheck`, `test` and `build` ran
  in CI on pull request #119 (`ci-moks-cms.yml` run 43917913695, commit `40d45ac`): `lint` pass, `typecheck` pass,
  `build` pass, image built and smoke-tested, `test` 1231 passed and 1 skipped over the three shards
  (`tests/post-files.test.ts`: 9 passed; `tests/push-post.test.ts`: 6 passed). Checked locally: the new files
  transpile (Bun).
- Delivery: #119 was stacked on the phase 1 branch and was merged into that branch 42 seconds after #118 had been
  squash-merged, so it never reached `master`. The same two commits were put on top of `master` and reach it through
  #120; release `pr-118` holds phase 1 only.
- Manual steps: none here. Phase 3 needs a `posts:draft` key and an `images:write` key as secrets of the site
  repository.

## Site images in R2, PNG stored as lossless WebP (2026-11-16, owner request, phase 1 of 3)

Owner request: "add png compression and store images in r2 instead of copy; make push mode to update content; content
should store in db and images should store in r2". Content is already in Postgres (the MDX files in the content image
are only an import path), so the work is images and the push. Owner decisions on 2026-11-16: PNG → WebP; a push from
git creates and updates **drafts only** (published posts are edited in the admin); delivered as pull requests.
Plan: (1) this change, site images in R2; (2) one push command for images and posts; (3) in `moks-tech/jithendar.com`,
push instead of the content image, then remove the init container. Full description in `docs/SITE_IMAGES.md`.

- **`PUT /api/v1/images/<path>`** stores a site image (`/images/…`) in R2 under `jithendar/www/site-images/` and
  records it in the new table `site_image`. New API key scope **`images:write`**, which only an admin can create.
  The type is read from the bytes and must match the file name; 5 MB, 12,000 px a side. SVG is accepted (these files
  come from the site's repository) unless it holds a `<script>`, an event handler attribute or a `javascript:` link.
  The same bytes pushed again change nothing. `GET /api/v1/images` lists paths with the SHA-256 of each pushed file.
- **PNG → lossless WebP** when smaller (sharp, already a dependency): the same pixels, 25.2 MB → 12.9 MB for the 88
  PNGs of jithendar.com (measured with libwebp). Lossy quality 90 saved only three points more, so it was not used.
- **URLs and content do not change.** Content keeps the `.png` path; `resolveImage()` gives pages the stored `.webp`;
  the `.png` URL still answers with a PNG made from the WebP, so `og:image`, the image sitemap, JSON-LD, feeds and old
  links get a PNG. No post body is rewritten and no redirect is added (the owner had accepted both; neither is needed).
- **Disk still wins.** `/images/…` files in `public/images/` are served and resolved exactly as before; R2 is used
  only for a path that is not on disk. So this change alone alters nothing for readers.
- **Serving** (`src/app/images/[...path]/route.ts`): through the site (no third-party request), `ETag` + `304`, the
  same `Cache-Control` as files on disk, sandboxing CSP, and up to 32 MB of bodies kept in memory per pod.
- The editor's image picker lists site images in R2 next to those on disk; the social card reads them too.
- Files: `src/db/migrations/0033_site_image.sql` (+ rollback), `src/db/schema.ts`, `src/lib/site-images.ts` (new),
  `src/app/api/v1/images/route.ts`, `src/app/api/v1/images/[...path]/route.ts`, `src/app/images/[...path]/route.ts`
  (new), `src/app/api/v1/_lib.ts` (`bodyBytes`), `src/lib/api-keys.ts`, `src/lib/media.ts`,
  `src/lib/site-config/image-bytes.ts`, `src/app/admin/_actions/shared.ts`, `src/app/admin/api-keys/*`, user guide
  (`src/lib/user-guide.ts`: API keys entry, one question), `docs/SITE_IMAGES.md` (new), `docs/EDITOR.md`,
  `docs/MEDIA.md`.
- Tests: `tests/site-images.test.ts` (paths, conversion with identical pixels, both URLs, ETag, replacement,
  JPEG and SVG, refused files, URL clashes, scopes and roles, the list, `resolveImage()`, the social card).
- No new dependency.
- Commands: **not run locally.** The environment has no `node_modules` and cannot install packages, so `npm run lint`,
  `typecheck`, `test` and `build` ran in CI on pull request #118 (`ci-moks-cms.yml` run 43916775375, commit `babbb7a`):
  `lint` pass, `typecheck` pass, `build` pass, image built and smoke-tested, `test` 1222 passed and 1 skipped over the
  three shards (`tests/site-images.test.ts`: 20 passed). `schema-contract` (run 43916775067) applied every migration,
  `0033_site_image.sql` included, to PostgreSQL 18: pass. Checked locally: every new or changed file transpiles (Bun),
  and the path, SVG, ETag and body-cache logic of `site-images.ts` passes with its imports stubbed (Bun test runner,
  3 tests, 26 assertions). The size figures come from converting the site's real PNGs with libwebp (Pillow), not with
  sharp. Not checked anywhere: a real R2 bucket (the tests use the in-memory stand-in, `tests/fake-r2.ts`).
- Open: no delete through the API (an image removed from the repository stays in R2); the in-memory body cache is per
  pod and has no metric.
- Manual steps: none for this change. For the site: an `images:write` key (Admin → API keys) and R2 configured
  (Admin → Storage), then phases 2 and 3.

## Invoices: send to a client, paid through a Razorpay link, PDF stored in R2 (2026-11-15, owner request)

Owner request: "admin can send invoices from admin login to clients and client can pay using razorpay link; all
invoices are downloadable and stored in R2". Full description in `docs/INVOICES.md`.

- **Admin → Invoices** (new menu item under Community; admins only, hidden from demo accounts): list with counts and
  amounts owed per currency, filters (drafts, unpaid, overdue, paid, void), New invoice, an invoice page, Settings.
- **Flow:** draft → Send → sent → paid, or void. Send gives the next number (`INV-2026-0007`, one sequence per prefix
  and year in `invoice_counter`, never skipped or reused), stores the PDF in R2, creates a Razorpay **payment link**
  for exactly the total and emails the client `/invoice/<token>`. Nothing holds a database transaction open across a
  network call; a send that fails before "sent" leaves a draft (keeping its number) and removes what it made in R2 and
  Razorpay.
- **Client page** `/invoice/<token>` (no sign-in; 32 random bytes): the invoice, Pay (Razorpay), Download PDF, Print.
  Never cached, never indexed, the token is kept out of the logs, and the path stays up in maintenance mode.
- **Paid** is recorded once by the first of: webhook `payment_link.paid` (amount and currency must match), the signed
  address Razorpay returns the client to, or an admin's "Mark as paid" (bank transfer; the link is cancelled first, and
  an online payment found at that moment wins). `payment_link.cancelled` / `.expired` take the Pay button away until
  "Create a payment link".
- **PDF** written by hand in `src/lib/invoice-pdf.ts` (no PDF dependency added: rule 15): A4, built-in Helvetica,
  several pages, clickable link. Stored at `jithendar/www/invoices/{year}/{id}/{random}.pdf`, rendered again on paid /
  void. Admin and client downloads serve the stored object; a missing one is rendered and stored again.
- Money is integers throughout (`src/lib/invoice-math.ts`); the form's live totals use the same functions as the server.
- Also: `loggedPath` now covers `/invoice/<token>` and route error lines use it (`http-errors.ts`); "invoice" is a
  reserved page slug; audit actions `invoice.*` are `notice`; StatusPill has `sent`, `overdue`, `void`.
- Files: `src/db/migrations/0032_invoices.sql` (+ rollback), `src/db/schema.ts`, `src/lib/invoice-math.ts`,
  `src/lib/invoice-pdf.ts`, `src/lib/invoices.ts`, `src/lib/razorpay.ts` (webhook branch, return-address signature),
  `src/app/admin/invoices/**`, `src/app/api/admin/invoices/[id]/pdf/route.ts`, `src/app/invoice/[token]/**`,
  `src/components/invoice/InvoiceSheet.tsx`, `src/proxy.ts`, `next.config.ts`, `src/lib/request-log.ts`,
  `src/lib/http-errors.ts`, `src/lib/site-config/maintenance.ts`, `src/lib/site-pages.ts`, `src/lib/audit.ts`,
  `src/lib/runtime-settings.ts` (Razorpay help text), `src/app/admin/layout.tsx` (menu), `src/components/admin/ui.tsx`,
  user guide (`src/lib/user-guide.ts`: article and three questions; `src/lib/user-guide-settings.ts`: Invoice settings;
  `GuideBrowser.tsx`), `docs/INVOICES.md`, `docs/HIRE_ME.md`.
- Tests: `tests/invoices.test.ts` (drafts, numbering, send and its failures, webhook, return address, mark paid, void,
  link renewal, client link, PDF storage, audit), `tests/invoice-pdf.test.ts` (arithmetic, encoding, PDF structure,
  paging); additions to `indexing`, `sign-out`, `tracing-config` and `user-guide` tests.
- Commands: `tests/invoice-pdf.test.ts` was run locally with Bun's test runner (11 passed), not with vitest, and the
  sample PDFs were checked with `qpdf --check` and by eye (rendered with `pdftoppm`). **Everything else was not run
  locally:** the environment has no `node_modules` and cannot install packages, so `npm run lint`, `typecheck`, `test`
  (including `tests/invoices.test.ts`) and `build` ran only in CI on the pull request; see its checks.
- **Not verified against the real services:** no Razorpay account or R2 bucket was available. The Payment Links
  request, the webhook payloads and the return-address signature follow Razorpay's documentation and are tested
  against a stand-in. Try it with `rzp_test_` keys first (`docs/INVOICES.md`, last section).
- Manual steps: Invoices → Settings (business name is required to send); on the Razorpay webhook switch on
  `payment_link.paid`, `payment_link.cancelled`, `payment_link.expired`; mention invoices and Razorpay in the privacy
  policy and terms if they do not already cover billing.
- Open: one tax line only (no split CGST/SGST, no tax-inclusive prices), no discounts, credit notes, partial payments
  or recurring invoices; refunds are made in Razorpay and do not change the invoice; invoices are not in the content
  backup; the look of the admin and client pages has not been seen in a browser.

## Restore keeps what hangs off posts and never grants roles from a backup file (2026-11-15, owner request after a repository review)

Two defects in `restoreStoredBackup` (`src/lib/backups.ts`), found in a review of the repository.

- **Data outside the backup was deleted.** A restore deleted every `post` and `category` row and inserted the backup's
  rows. Six SEO tables reference `post` with ON DELETE CASCADE and are not in a backup (`seo_drafts`,
  `seo_content_audits`, `seo_article_optimizations`, `seo_internal_link_suggestions`, `seo_ml_related_articles`,
  `seo_promo_opportunities`), four more with ON DELETE SET NULL, and `news_topics` references `category`: every restore
  emptied or unlinked all of them. Posts and categories are now updated in place (`KEEP_ROWS`); only rows the backup
  does not have are deleted. Kept posts get a placeholder slug first, so two posts that traded slugs since the backup
  do not collide on the unique `collection + slug` index while they are updated one by one.
- **Roles came from the file.** Missing accounts were recreated with the `role` in the backup's `user` rows, and a plain
  zip is accepted even with encryption on, so anyone who can write to the backup bucket could plant an admin and set
  its password with “Forgot password”. Recreated accounts are now always readers. `RestoreResult.rolesNotRestored`
  counts those that were staff in the backup; the success message says so and the `backup.restore` audit entry names
  them.
- Files: `src/lib/backups.ts`, `src/app/admin/backups/page.tsx` (success message), `src/lib/user-guide.ts` (Backups
  article), `tests/security-admin.test.ts` (three new restore tests), `docs/MEDIA.md`.
- Commands: **not run locally.** The environment this was written in has no `node_modules` and cannot install packages
  (and has Node 22, not ≥ 24), so `npm run lint`, `typecheck`, `test` and `build` ran only in CI on the pull request;
  see its checks.
- Open: SEO rows of a kept post are not rolled back with it (a draft made after the backup stays next to the older
  text). `media` is still deleted and inserted again, so `image_generation.media_id` (ON DELETE SET NULL) loses its
  link on a restore. A plain zip is still accepted while encryption is on (older backups need that).

## Admin menu reorganised: one entry per area, icons, filter, pins, a narrow menu (2026-11-15, owner request)

First step of the admin UI plan the owner approved ("inspire from WordPress … reorganise admin menu"). Described in
`docs/ADMIN_MENU.md`.

- The sidebar's 8 categories with 43 links are now 14 entries, each with an icon: Dashboard, Posts, Media, Pages,
  Comments, Inbox, Billing, AI newsroom, SEO & insights (Traffic / Content / Authority & health), Practice,
  Appearance, Users, Tools, Settings. An entry with one page is a link; the others open and close. **No address
  changed.** Billing is one more entry than the approved list: it holds Payments, and Invoices from the invoices pull
  request, which did not exist when the list was agreed.
- New in the menu: Posts → Add new, Pages → Add new, and the sections of Appearance & settings people look for by name
  (Menus, Homepage, Typography & colours, Settings → General). The Appearance editor now follows a link to another of
  its sections while it is open (`AppearanceEditor.tsx`).
- **Filter menu** (every word typed; Enter opens the first match), **pins** (the star beside a page; listed first),
  **Collapse menu** (icons only on large screens; an icon opens its pages in a panel beside it). The user manual is
  **Help** at the foot of the menu.
- `src/lib/admin-menu.ts` decides where each page sits; `src/app/admin/layout.tsx` still decides who may see it and
  counts the badges. A page the menu file does not know shows under its old category instead of disappearing.
- The narrow menu and the pins are kept in a cookie (`admin_nav`, path `/admin`) that the layout reads, so the sidebar
  does not jump after a page loads; which entries are open stays in `localStorage`.
- Removed: "Expand all / Collapse all" (the filter replaces it).
- Files: `src/lib/admin-menu.ts` (new), `src/components/admin/AdminNav.tsx` (rewritten: `AdminSidebar`),
  `src/components/admin/menu-icons.tsx` (new), `src/app/admin/layout.tsx`, `src/app/admin/appearance/AppearanceEditor.tsx`,
  `src/lib/user-guide.ts` (tour of the admin; "Where did a page go?"), `tests/admin-nav.test.tsx` (rewritten),
  `docs/ADMIN_MENU.md`.
- Commands: **not run locally** (no `node_modules`, packages cannot be installed): `npm run lint`, `typecheck`, `test`
  and `build` ran only in CI on the pull request; see its checks. The icons were rendered to an image and looked at.
- **Not seen in a browser.** Spacing, the panel's position beside an icon and the phone layout need a look after
  deploying; the classes follow what the old sidebar and other admin components already use.
- Open: the menu's top bar, admin-wide search (Ctrl/Cmd K) and the Help link's final place come with step 3 of the
  plan; "Widgets" under Appearance with step 6.

## User manual: in the admin, optionally public, searchable, with draw.io diagrams (2026-11-15, owner request)

Owner request: a user manual for admins and read-only demo users after sign-in, searchable and filterable by category,
with an FAQ, draw.io diagrams, every setting and option explained in simple words (SEO agent, AI/ML, integrations, MCP,
the executor, CrewAI), optionally public and indexable, and kept up to date as features change. Details: [USER_GUIDE.md](USER_GUIDE.md).

- **Admin → User manual** (`/admin/user-manual`, first item under Overview; the demo banner links to it): 42 guides and
  29 FAQ in plain words across 9 categories, 8 draw.io diagrams, and a settings reference (every setting with what it does
  and its default). Authors see only the parts about pages they can open.
- **Search and filters:** type-ahead suggestions (Enter or a click jumps to the entry and opens it), `/` to focus search,
  kind chips (All, Guides, FAQ, Settings) and category chips with live counts; the address bar keeps the view.
- **Public:** Appearance & settings → General → **Public user manual** (`general.features.publicGuide`, default off)
  serves the same content at `/user-manual`: ISR, canonical, `index, follow`, in `sitemap.xml`, `FAQPage` JSON-LD.
  Off: 404 and not in the sitemap. `user-manual` is a reserved page slug.
- **Settings reference:** Automation & AI (SEO agent), Advanced settings and MCP scopes are generated from the code
  registries; Appearance, Integrations and Storage & email are hand-written with the exact form labels.
- **Kept current:** `tests/user-guide.test.ts` fails when an admin menu page, a form label, an SEO/Advanced setting,
  an MCP scope or a diagram is not covered, or when the manual links to a removed page. AGENTS.md rule 16 makes
  updating the manual part of every feature change.
- **Diagrams:** sources `docs/guide/diagrams/*.drawio`, exported by `scripts/export-guide-diagrams.sh` to
  `public/guide/*.drawio.svg` (editable in draw.io; plain-text labels keep each SVG ~20 KB).
- Files: `src/lib/user-guide.ts`, `src/lib/user-guide-settings.ts`, `src/components/guide/GuideBrowser.tsx`,
  `src/app/admin/user-manual/page.tsx`, `src/app/user-manual/page.tsx` (all new); `src/app/admin/layout.tsx`,
  `src/app/admin/appearance/panels.tsx`, `src/lib/site-config/schema.ts`, `src/lib/settings.ts`, `src/lib/site-pages.ts`,
  `src/lib/seo/sitemap.ts`; tests `tests/user-guide.test.ts` (new), `tests/sitemap.test.ts`, `tests/discussions.test.ts`;
  docs `docs/USER_GUIDE.md` (new), `AGENTS.md`.
- Commands: `tsc --noEmit` pass; eslint on changed files pass; `npm test` 97 files / 1179 tests pass (1 skipped);
  `next build` (APP_ENV=production) pass: `/user-manual` static with 5 min revalidation, `/admin/user-manual` dynamic.

## User manual as a documentation site: contents tree, one page per entry, print (2026-11-15, owner request)

Owner request: "improve user manual like enterprise software". Four parts were agreed, as phased pull requests: this
layout, then task-based articles, reference pages (roles and permissions, glossary, troubleshooting, what's new) and a
Help link on every admin page. This is the first. Details: [USER_GUIDE.md → Layout](USER_GUIDE.md).
(This entry sits below the one it continues, not at the top, so that it merges cleanly next to a backup-restore fix
that adds an entry at the top at the same time.)

- **One page per entry.** `/admin/user-manual/<id>` and, while the manual is public, `/user-manual/<id>`: breadcrumbs,
  title, who the page is for, "Page n of m", an On this page list, the text and diagram, where the page is in the
  admin, the settings of that page (the settings-reference groups with the same `href`), related entries, previous and
  next in reading order.
- **Contents tree** beside every page of the manual (`GuideSidebar`): categories as `<details>`, no JavaScript, the
  current page marked and its category open; folds away under Contents below the `lg` breakpoint.
- **Home page**: guides are cards by category that link to their pages (title and summary only; a search shows one
  ranked list). The FAQ and the settings reference stay on the home page. A type-ahead suggestion opens the entry's page.
- **Print**: `Print / Save as PDF` on an entry, and `/…/print`, the whole manual on one page with a contents list. Print
  hides the site's and the admin's chrome with the rule the SEO report page uses.
- **Search engines** (public copy): guide pages are indexable, self-canonical and in `sitemap.xml`; question pages are
  `noindex, follow` (the home page answers them in full, with `FAQPage` data); the print page is `noindex` with the
  home page as canonical. Guide text is no longer repeated on the home page.
- Files: `src/lib/user-guide.ts` (bases, `guideToc`, `guideReadingOrder`, `guideNeighbours`, `guideRelated`,
  `sameAdminPage`; the "Using this manual" entry), `src/components/guide/` (`parts.tsx`, `GuideSidebar.tsx`,
  `GuideArticle.tsx` new; `GuideBrowser.tsx`), `src/app/admin/user-manual/` (`page.tsx`, `[id]/page.tsx`,
  `print/page.tsx`), `src/app/user-manual/` (the same three), `src/lib/seo/sitemap.ts`, `tests/user-guide.test.ts`,
  `tests/user-guide-pages.test.tsx` (new), `tests/sitemap.test.ts`, `docs/USER_GUIDE.md`.
- Commands: **not run locally.** The environment this was written in has no `node_modules` and cannot install packages
  (and has Node 22, not ≥ 24), so `npm run lint`, `typecheck`, `test` and `build` ran only in CI on the pull request;
  see its checks. **Nobody has looked at the pages in a browser yet**: the layout was written against the existing
  design tokens and component patterns, and the owner checks how it looks.
- Open: printing in dark mode keeps the dark theme's text colours on the article (the admin shell is forced white).

## Read-only demo accounts with email invitations (2026-11-14, owner request)

Owner request: demo users who see what an admin sees but cannot edit anything, as many as needed, invited by email.
Details: [AUTH.md → Demo accounts](AUTH.md#demo-accounts-read-only-for-product-demonstrations).

- New stored role `demo`. The proxy stamps the request method; `getSessionUser()` makes a demo account an admin on
  GET/HEAD and a non-staff `demo` on every write, so all existing role checks refuse its writes (`lib/demo.ts`).
- Admin → Users: **Invite demo users** form (email, optional name), Demo option in the role picker, **Resend invite**.
  Invitation email with a 72-hour set-password link; `/reset-password?invite=demo` wording.
- Admin shell shows a read-only banner and a "demo" badge. Backup download refused (route + hidden links); comments
  refused; friendly read-only messages from the editor, `seoRoute` APIs and server actions.
- Fix found on the way: role changes and bans now end sessions through Better Auth, so they also reach sessions held
  in Redis (previously only the Postgres session rows were deleted).
- Files: `src/lib/demo.ts` (new), `src/lib/session.ts`, `src/lib/auth.ts`, `src/lib/users.ts`, `src/lib/admin.ts`,
  `src/lib/comments.ts`, `src/lib/comment-types.ts`, `src/lib/seo-intel/http.ts`, `src/proxy.ts`,
  `src/app/admin/layout.tsx`, `src/app/admin/users/page.tsx`, `src/app/admin/backups/page.tsx`,
  `src/app/api/admin/backup/route.ts`, `src/app/reset-password/{page,ResetPasswordForm}.tsx`,
  `src/components/AccountMenu.tsx`, `tests/demo-users.test.ts` (new), `docs/AUTH.md`.
- Commands: `tsc --noEmit` pass; eslint on changed files pass; `npm test` 96 files / 1168 tests pass (1 skipped);
  `npm run build` could not run in this worktree (`node_modules` is a symlink outside the Turbopack root).
- Open: a demo account sees real personal data (users, messages, bookings, comments). Masking it is not built.

**Manual configuration required:** email must be set up (Admin → Storage & email) before invites can be sent.

## Admin MCP tools and agent skills for AI visibility, rankings and backlinks (2026-11-14, owner request)

Fourth part of "add what is worth taking from open-seo": its MCP tools and agent skills, on this site's admin MCP.

- `/mcp/admin` (seo:read, read-only): `get_ai_visibility`, `get_ai_prompt_answers(prompt_id)`, `get_tracked_keywords`,
  `get_backlinks`; prompt `ai_visibility_review`. Prompts, AI answers and source titles are returned as
  `untrusted_content`. Web side: data views `ai-visibility`, `ai-prompt`, `tracked-keywords`, `backlinks`
  (`callbacks-v4.ts`). No new write path; the approval boundary test still covers every tool.
- Agent skills in `.claude/skills/`: `seo-weekly-review`, `ai-visibility-review`, `keyword-research`,
  `backlink-review` (read and suggest; ask before any flow).

## AI visibility: are ChatGPT, Claude, Perplexity, Gemini and Google AI Overviews citing the site? (2026-11-14, owner request)

Third part of "add what is worth taking from open-seo". Details: [seo/AI_VISIBILITY.md](seo/AI_VISIBILITY.md).

- Weekly job `ai_visibility` (web worker; Run now): every active prompt goes to every enabled, configured assistant
  with web search on. Answers, cited sources, cited rank and name mentions are stored per prompt, assistant and day
  (`0031_seo_ai_visibility.sql`, additive, manual rollback).
- Claude through the Anthropic SDK (`web_search_20260209`, server-side refusal fallback, exact cost from usage);
  ChatGPT (Responses API), Perplexity (Sonar) and Gemini (Search grounding) over HTTPS; Google AI Overview through
  DataForSEO. Each is off until switched on and its key (and, for ChatGPT/Gemini, model id) is set.
- Admin → AI visibility: cited share per assistant with a weekly trend, prompt × assistant grid, prompts no assistant
  cites (Send to editorial calendar), domains cited instead, per-prompt answer history. Prompts by hand or from
  question-like Search Console queries.
- Off by default; monthly cap $10 across assistants, checked before each call. `scripts/set-ai-visibility-config.sh`.

**Manual configuration required:** keys for the assistants beyond Claude; switch on in Settings.

## DataForSEO: volume, keyword difficulty, live ranks and backlinks (2026-11-14, owner request)

Second part of "add what is worth taking from open-seo". Search Console cannot give search volume, difficulty, rankings
for keywords without impressions, or backlinks; DataForSEO (pay as you go) can. Details: [seo/DATAFORSEO.md](seo/DATAFORSEO.md).

- New jobs (web worker, like `keywords_refresh`; no CronJobs): `dataforseo_keywords` (daily, only stale queries),
  `serp_ranks` (weekly, tracked keywords), `backlinks` (weekly, off by default: separate DataForSEO subscription).
- Keywords: **Volume** and **KD** columns (sortable, in the CSV). Tracked keywords: live Google position, AI Overview
  flag, top results, volume/KD, and a form to track any keyword. New **Backlinks** page (gained/lost referring domains).
  Integrations: DataForSEO status, month spend and Run now.
- Settings → Data sources → DataForSEO: off by default; market (location 2840 US, language en), monthly cap $5.
  Spend is DataForSEO's returned `cost`, summed per month from `seo_sync_jobs.detail.costUsd`; a run stops before a
  request that would cross the cap.
- Migration `0030_seo_dataforseo.sql` (four new tables; additive), manual rollback file. `scripts/set-dataforseo-config.sh`.

**Manual configuration required:** a DataForSEO account with funds; `scripts/set-dataforseo-config.sh`; switch on in
Settings. Backlinks also need DataForSEO's Backlinks subscription.

## AI crawlers, llms.txt and seven new technical checks (2026-11-14, owner request)

Owner request: add what is worth taking from open-seo (github.com/every-app/open-seo, MIT). This first part covers
crawler access and the technical audit.

- **robots.txt**: one explicit group per AI crawler (`src/lib/seo/ai-crawlers.ts`): answer engines (OAI-SearchBot,
  ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot, Perplexity-User) and training crawlers (GPTBot, ClaudeBot,
  Google-Extended, Applebot-Extended, CCBot, meta-externalagent). Policy per site: `aiCrawlers` in `site.json`
  (`search` / `training`, `allow` or `block`). All three sites are set to allow both, so what crawlers may fetch is
  unchanged.
- **/llms.txt** (llmstxt.org): published, indexable, self-canonical articles by category, with the public MCP server
  when `PUBLIC_MCP_ENABLED` is on (`src/lib/seo/llms.ts`, `src/app/llms.txt/route.ts`).
- **Technical audit** (`technical.ts`), new checks: `ai_crawlers` (robots.txt against the policy, then the home page
  requested with each allowed crawler's User-Agent; a 401/403/429/503 or a bot-challenge page means a CDN or firewall
  rule turns it away), `thin_content` (< 300 words of main text), `js_rendering` (< 50 words and scripts: text needs
  JavaScript), `slow_response` (≥ 1.5 s info, ≥ 3 s warning), `dead_end` (no internal links), `click_depth` (> 3 clicks
  from home), `title_length` and `description_length`. The fetcher now records `elapsedMs` and can send another
  User-Agent.
- The live AI-crawler request comes from this server, not from the vendors' addresses: a block there is a strong hint
  that Cloudflare's AI-crawler or bot settings turn crawlers away, not proof.

Commands: `npx vitest run tests/seo-ai-crawlers.test.ts tests/seo-intel-technical.test.ts tests/indexing.test.ts`
(69 passed); full lint/typecheck/test results in the pull request.

## deploy.sh removed; the deploy workflow applies everything (2026-11-14, owner request)

Owner request: "Remove deploy.sh, whatever it is doing can you do it via workflow." Delivered as a pull request from a
cloud session (branch `ci/deploy-via-workflow`; nothing merged, nothing applied to the cluster).

**What deploy.sh did, and where it is now**

| deploy.sh step | Now |
|---|---|
| Check three Secrets exist | Dropped: CI cannot read Secrets. A missing one shows as a failed rollout |
| `kubectl apply -k minikube --dry-run=server`, then apply | `deploy-minikube.yml`, on merge and on manual runs. New: the site group is applied in full (`scripts/ci-app-manifests.py --all`), not only its application objects |
| Restart the site on `:latest`, wait | Manual run: input `restart_site` (default on). On merge the image workflow already restarts it |
| `scripts/smoke.sh` | Unchanged step; now also runs when another workload failed to roll out |

**Decisions (asked, owner chose)**
- *Privileged objects (Namespace, ServiceAccounts, RBAC including CI's own, mesh policies):* "apply all on merge",
  over a manual-run job or keeping a kubectl command. This reverses the rule "a commit cannot widen CI's own access";
  the consequences are written in DEPLOYMENT.md ("What moved from a person to CI") and in the header of
  `minikube/85-ci-applier.yaml`.
- *seo-agent group:* CI now applies its application objects on merge (it was hand-applied only); CronJobs stay manual.
- Kept out of CI without being asked, to limit the new reach: Secrets (so the applier gets no Secret access), and the
  ClusterRole/ClusterRoleBinding (cluster-wide RBAC). `scripts/setup-ci-applier.sh` applies those.
- New: when a group's ConfigMap changed, the workflow restarts that group's Deployments (pods read it at start).

**Files.** Removed `deploy.sh`. Changed `.github/workflows/deploy-minikube.yml`, `scripts/ci-app-manifests.py`
(`--all`), `minikube/85-ci-applier.yaml` (wider Role, new ClusterRole for the Namespace object),
`scripts/setup-ci-applier.sh` (new can/cannot checks, three groups), `ci-repo.yml`, `ci-jithendar-com.yml` and
`dependabot.yml` (comments, shellcheck list), `scripts/tests/kube-context.test.sh`, `setup-practice-runner.sh`, and
the references in `README.md`, `minikube/`, `AGENTS.md`, DEPLOYMENT.md and five other docs. Published articles and
their diagram sources that describe `deploy.sh` are unchanged (they describe the repository as it was).

**Commands run → result**
- `scripts/ci-app-manifests.py` on the three groups (site rendered by concatenating the kustomization's files;
  no `kubectl` in the sandbox): site `--all` 20 objects applied, 4 left (2 token Secrets, ClusterRole,
  ClusterRoleBinding); seo-agent 7 applied, 15 CronJobs left; practice-executor unchanged (7 / 11). A Namespace other
  than `jithendar`, an object in another namespace and an unknown kind each stop the run (exit 2). Pass.
- The workflow's apply script against a **stub** `kubectl`, five cases (ConfigMap changed on merge, manual run,
  nothing changed, old Role → "forbidden", one workload not ready). Pass. This checks the script's logic only.
- `bash -n` on the workflow's three scripts and the changed shell scripts; the workflow file parses as YAML. Pass.
- **Not run:** anything against the cluster. `kubectl diff`'s header format (used to spot a changed ConfigMap) and the
  new RBAC rules are untested on mk4. `shellcheck` and the kube-context test run in CI on the pull request.

**Open issues**
- The deploy job has failed on recent merges because `deployment/practice-executor-api` and
  `deployment/practice-dispatcher` are past their progress deadline in the cluster (runs of 2026-11-13). The site part
  applied. Not caused or fixed here; it will keep the job red until those Deployments are healthy.

**Manual steps required (owner), in this order**
1. Before or right after merging: from this branch, `KUBE_CONTEXT=mk4 scripts/setup-ci-applier.sh`. It applies the
   wider Role and the ClusterRole (CI cannot grant itself these) and re-tests the token. Until then the deploy job
   stops at the server dry run with "forbidden" and changes nothing.
2. If the merge ran before step 1: Actions → deploy to minikube → Run workflow.

## In-article image and video generation, automatic drafts, pull-request-only CI (2026-11-12, owner request)

Delivered as a pull request from a cloud session (branch `feat/editor-generation-pr-ci`, owner approved pushing a
branch for review; nothing merged).

- **Automatic drafts**: the "Import as draft" list on Admin → Posts is gone. `syncBundledPosts()` (`lib/bundled-posts.ts`,
  called from `instrumentation.ts`) turns new `content/{blog,news,projects}/*.mdx` files into drafts at server start.
  Ledger table `bundled_import` (migration 0027): each file once, so permanently deleted posts stay deleted. The first
  start after this release also records every existing post's file.
- **Generate in the article**: toolbar buttons and `/generate` slash commands in `BlockEditor.tsx`; the prompt is built
  from the selection or the current section (`inlinePrompt`).
- **Video generation**: `lib/video-generation.ts`, routes under `/api/admin/videos/`, `GenerateVideoDialog.tsx`,
  `::video{loop="true"}` (GIF-style). `image_generation` gained `kind`, `operation`, `duration_seconds`; image limits
  now count images only. Settings group "Video generation" in Advanced settings; `.env.example` updated.
- **Video destinations** (owner request, same day): `lib/video-destinations.ts` sends an inserted clip to this site's
  media library (R2), Cloudflare Stream, Mux or Bunny Stream. Each is switched on or off in Advanced settings → Video
  destinations; the dialog lists only enabled, fully configured ones. External players are whitelisted in `embedUrl()`;
  `::embed` gained `ratio`. `image_generation` gained `destination`, `external_id` (same migration 0027).
- **Members-only articles** (owner request, same day): per-post switch and preview percentage (editor → Access), site
  default in Advanced settings (`MEMBERS_PREVIEW_PERCENT`, 30). Migration 0028 (`post.members_only`,
  `post.preview_percent`), `lib/members.ts`, `components/MembersGate.tsx`, `app/_actions/members.tsx`; JSON-LD and the
  public Ask index respect it. See `docs/EDITOR.md`.
- **CI**: `ci-jithendar-com.yml`, `ci-seo-agent.yml`, `ci-practice-executor.yml`, `deploy-minikube.yml`,
  `grafana-dashboards.yml`, `ci-repo.yml` no longer have a `push` trigger. Images are built only when a pull request is
  merged into `master`, tagged `pr-<number>` and `latest`. `ci-content.yml` is unchanged (owner instruction);
  `infra.yml` is unchanged too (see open issues).

**Commands run → result**
| Command | Result |
|---|---|
| `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` | **Not run.** The session could not install dependencies (no package registry access). They run in `check` on the pull request |
| Syntax-only compile of the changed TypeScript files (no dependencies) | No syntax errors |
| YAML parse of every workflow | Pass |
| A real Veo generation | **Not run.** No Gemini key; tests use canned provider responses |

**Open issues**
- Video generation **requires manual configuration** (`GEMINI_VIDEO_MODEL`) and one real generation to confirm the API
  shapes and the parameters the chosen model accepts.
- `infra.yml` still applies Terraform on push to `master`: its `aws-infra` environment is restricted to the `master`
  branch, and a `pull_request` run may not satisfy that rule. Decide whether to move it to the merged-pull-request trigger.
- The cluster still runs `:latest` (manifests, CronJobs and sandbox pods name it); `pr-<number>` is the same image kept
  for rollbacks.
- Cloudflare Stream, Mux and Bunny Stream **require manual configuration** and one real upload each to confirm the API
  shapes and the players' loop options. Videos sent there are not listed or deletable in Admin → Media, Uploaded videos
  sent to a service also keep their copy in the media library (`lib/video-publish.ts`).
- Members-only: search engines index only the preview (the full text is not served to crawlers). Comments under a
  gated article stay visible to everyone. Signed-in readers see the sign-in prompt for a moment while the rest loads.
- Generated images and videos from the editor carry no embedded AI-provenance metadata (the news desk's covers do).
- A pull request that changes only `minikube/seo-agent-*.yaml` or `minikube/practice-executor-*.yaml` still rebuilds
  that image on merge (the site workflow skips such merges through its `scope` job).

## Paid calls with Razorpay on /hire-me (2026-11-12, owner request)

"Make payment and book call; price based on minutes, per-minute rate from Admin → Hire me"; "from India INR, all
other countries USD". Details in `docs/HIRE_ME.md` → *Paid calls (Razorpay)*. Left uncommitted (A3.12).

- **Config** `hireMe.paidCall` (off by default; existing stored configs get it from the defaults): rates per minute in
  INR and USD, min/max/step minutes, title, summary, booking link. Validation: both rates and a booking link when on.
- **Server** `src/lib/razorpay.ts`: order creation (amount computed on the server; currency from `CF-IPCountry`),
  Checkout signature check, webhook handler, admin list. Actions `src/app/_actions/payments.ts`; route
  `src/app/api/razorpay/webhook/route.ts`; keys in Advanced settings (`runtime-settings.ts`, group `razorpay`).
- **DB** `hire_payment` — migration `0026_hire_payment.sql` + rollback (applied automatically on start).
- **UI** `src/components/hire/PaidCall.tsx` (section + hero link on /hire-me, only when on); Admin → Payments
  (`src/app/admin/payments/page.tsx`, nav entry); Paid calls panel and `AmountField` (exact decimal input) in Appearance.
- No new dependencies (Razorpay REST API via `fetch`, Checkout script loaded on click).

| Command | Result |
|---|---|
| `npx vitest run tests/razorpay.test.ts` (new, 10 tests) + hire-me + calcom | pass (48/48) |
| `npm test` | pass: 81 files, 964 tests, 1 skipped |
| `npm run typecheck` | pass |
| `eslint` on changed files | pass (no output) |
| `npm run build` | pass (`/api/razorpay/webhook`, `/admin/payments` built) |
| Real Razorpay payment (test or live) | **Not run** — no keys; requires manual configuration |

**Manual steps (owner):** Razorpay keys + webhook in Advanced settings; enable International payments for USD; set
rates and switch on in Appearance → Hire me; test with `rzp_test_` keys first; update privacy policy and terms.

## Site review fixes (2026-11-12, owner request "review jithendar.com and find gaps", then "fix everything")

Review of the live site, this repo and the cluster; changes left uncommitted (A3.12). Branch `fix/site-review`.

- **Password reset** (open since the auth phase: reset emails pointed nowhere): `/forgot-password` (Turnstile, same answer
  whether or not the address exists) and `/reset-password` (token from Better Auth's redirect; invalid/expired link
  explained). "Forgot password?" on the sign-in form only when mail is configured. A reset revokes every session.
- **Email verification**: required for email+password sign-in **only while mail can be sent** (`mailConfigured()`);
  saving the email settings rebuilds the auth instance on every replica (`broadcastInvalidate("integrations")`).
  Sign-up then shows "check your email"; an unverified sign-in resends the link. Migration
  `0025_grandfather_email_verified.sql` marks existing accounts verified so nobody (the admin included) is locked out.
- **Icons**: `public/favicon.ico` (16/32/48), `apple-touch-icon.png` (180, opaque), `icon-192/512.png`, all rendered
  from `src/app/icon.svg`; in `public/` so a favicon uploaded in Admin → Branding still wins. `app/manifest.ts`.
- **/hire-me** share image (its own `openGraph` dropped the default) and `summary_large_image` card.
- **`/.well-known/security.txt`** (RFC 9116): Contact = /contact, Expires always 360 days ahead.
- **404**: one robots tag (`noindex, follow`) instead of Next's `noindex` plus the layout's `index, follow`.
- **robots.txt** no longer names /argocd, /vault, /db, … (it only advertised them). Deploy **after** Cloudflare Access
  is enforced (miniKube `docs/cloudflare-access-and-db-backups.md`), which answers crawlers there with a login or 403.
- **Deployment** (`minikube/30-jithendar-com.yaml`): topology spread now `DoNotSchedule` with `matchLabelKeys:
  [pod-template-hash]` and `nodeTaintsPolicy: Honor` (both replicas had landed on worker3; one node = full outage);
  memory limit 1Gi → 1536Mi (pods used 780–874Mi). `kubectl apply --dry-run=server` passed.

- **Admin backups as zip, encryption optional** (owner request "enable backups in r2 in zip file and encryption is
  optional"): each backup is `jithendar-backup-{stamp}.zip` with `backup.json` and an unencrypted `README.txt`. New
  switch *Encrypt backups* (Admin → Backups, default on, also for settings saved before it existed): on, `backup.json`
  is WinZip AES-256 with the passphrase (verified opening with `bsdtar --passphrase`; plain zip with `unzip`); off, a
  plain zip and no passphrase needed. Turning it off keeps the passphrase for older backups. Legacy `.json.gz.enc`
  backups are still listed, downloaded and restored. New dependency `@zip.js/zip.js@2.24.0` (BSD-3, no dependencies):
  Node has no AES zip writer. `docs/MEDIA.md` updated.

**Not changed, needs the owner:** HSTS `includeSubDomains` (deliberately left out in `next.config.ts`; every live
subdomain is HTTPS, `db.jithendar.com` is a dangling record); the About page description (served from the database,
Admin → Pages, not `content/pages/about.mdx`); a script-src Content-Security-Policy (AdSense, GA4, Cal.com, Turnstile
need a tested allowlist); the news sitemap is empty only because nothing was published in the last 48 h.

**Commands → result** (Node 26.13): `npm run lint` pass; `npm run typecheck` pass; `npm test` 951 passed, 1 skipped
(new `tests/site-review.test.ts`; updated `tests/indexing.test.ts`, `admin-ops.test.ts`, `security-admin.test.ts`); `npm run build` pass (one pre-existing Edge
Runtime warning in `src/lib/request-log.ts`).

## One CMS (D-86) follow-up: last /admin/seo links (2026-11-11, owner request "merge SEO dashboard and CMS in 1")

Reviewed master after `6cb34e1` (D-86: SEO pages in `app/admin/(growth)`, one sidebar, SEO overview in the Dashboard,
GSC/GA4 in Integrations, per-post insights at `/admin/posts/{id}/insights`, old `/admin/seo/*` URLs redirect). The web
app had no remaining `/admin/seo` page links. Fixed what still pointed at the old area:

- seo-agent: review links in MCP results and emails → `/admin/review/{id}`; MCP `service_documentation_url` →
  `/admin/automation/mcp`; sync `runs_url` → `/admin/sync`; docstrings (`review.py`, `mcp/admin.py`, `seo_data.py`,
  `tests/test_mcp.py`).
- docs/seo: ARCHITECTURE, FLOWS, MANUAL_SETUP, OPERATIONS, SECURITY use the new paths; PLAN.md marked historical.
  DECISIONS.md and PROGRESS.md keep their history.

**Commands → result** (master `6cb34e1` + this change): www `npm run lint`, `npm run typecheck` pass, `npm test` 934
passed, 1 skipped, `next build` pass (merged routes `/admin/calendar`, `/admin/review`, `/admin/automation`,
`/admin/posts/[id]/insights`; `/admin/seo/[[...rest]]` only redirects). seo-agent ruff, mypy pass, pytest 367 passed,
19 skipped (Postgres tests need a database). GitHub CI on master: green for #43 and `6cb34e1`.

## Cal.com integration for Hire me (2026-11-11, owner request "integrate cal.com to schedule meeting")

- Pop-up scheduling: `BookingLink` opens Cal.com's embed (`Cal("modal", {calLink, calOrigin, config})`, API checked
  against `app.cal.com/embed/embed.js` on 2026-11-11) for cal.com links or a configured self-hosted Cal.com; script loaded
  on the first click only; blocked script → booking page; GA4 `booking_completed` via `bookingSuccessfulV2`. Config:
  `hireMe.embedBooking` (default on), `hireMe.calOrigin`.
- Webhook `POST /api/cal/webhook` (`src/lib/calcom.ts`): HMAC-SHA256 `X-Cal-Signature-256` with `CAL_WEBHOOK_SECRET`
  (Advanced settings → Cal.com bookings, encrypted); `cal_booking` table (migration 0024 + rollback); Admin → Bookings.
- Privacy policy source: Cal.com scheduler, the booking copy kept here, deletion on request.

**Commands → result**: `npm test` 917 passed, 1 skipped; lint, typecheck pass; new `tests/calcom.test.ts` (20 tests) (link parsing, signature, created / repeated /
rescheduled / cancelled / ping / bad JSON / oversized, upcoming vs past, the route, migration + rollback). `next build`
pass (`/hire-me` ○, `/api/cal/webhook` and `/admin/bookings` ƒ). Standalone build + Playwright through the proxy: no
Cal.com request before the click; click → `embed.js` and the `rick/get-rick-rolled` scheduler (Cal.com's public demo)
open in a pop-up on /hire-me; with Cal.com blocked the click navigates to the booking page.

**Manual**: Cal.com webhook + secret (docs/HIRE_ME.md "Cal.com integration"); live privacy policy text in Admin → Pages.

## Hire me page: consulting, freelance, speaking, mentoring (2026-11-11, owner request)

`/hire-me` with availability, four offers (prices and Cal.com links from the admin), production highlights, selected
work, skills, experience, process and an enquiry form; a call to action at the end of articles. See `docs/HIRE_ME.md`.

- Config: `hireMe` section in the site configuration (`src/lib/site-config/schema.ts`, defaults: page on, all prices 0 =
  "On request", no booking links); Admin → Appearance → Hire me (`HireMePanel`). Stored configs get the defaults via
  `mergeKnown`; no config migration.
- Résumé facts in `src/config/hire-me-profile.ts` (owner's résumé, 2026-11-11); phone, personal email and CV download
  left out; Terraform Associate left out (dated June 2026).
- Enquiries: `submitEnquiry` + `enquiryInput` (`src/lib/contact.ts`), migration `0023_contact_enquiry.sql` (+ rollback),
  Admin → Messages "Enquiries" filter with kind badge and details, `[Kind]` email subjects; shared hourly limits.
- UI: `src/app/hire-me/page.tsx` (ISR 300 s), `src/components/hire/{EnquiryForm,BookingLink,HireCta,track}`;
  sitemap entry while enabled; `/hire-me` in the link checker's static routes; privacy policy source updated.

**Commands → result**: `npm test` 897 passed, 1 skipped (incl. new `tests/hire-me.test.ts`, 17 tests); `npm run lint`,
`npm run typecheck`, `next build` pass (`/hire-me` ○ 5m/1d). Standalone build against PostgreSQL 18: 200, `s-maxage=300`,
JSON-LD and sitemap entry present; Playwright (iPhone 13 + 1280 px): no horizontal overflow, no page errors, "Enquire" on
Mentoring preselects Mentoring, budget only for consulting/freelance; article call to action rendered.

**Manual**: Cal.com links and prices in the panel; header button/menu; privacy policy bullet in Admin → Pages.

## Article: caching, SSG, ISR and image optimisation (2026-11-11, owner request)

`content/blog/caching-isr-ssg-image-optimisation-nextjs.mdx` (`status: review`, 15 min by `readingTimeMinutes`): the
caching layers of the site from browser to database, SSG vs ISR vs dynamic rendering, the cross-replica ISR cache, the
warm-up, image optimisation with measured sizes, metrics, trade-offs and a checklist. Six draw.io figures
(`docs/knowledge-sharing/caching-web-performance/diagrams/`: `.drawio` sources, `build_diagrams.py`, `render_png.py`;
SVG + PNG in `public/images/caching-web-performance/`). Notes and facts to re-check:
`docs/knowledge-sharing/caching-web-performance/README.md`.

**Commands → result**: `build_diagrams.py` (label-fit and page-bounds checks pass), `render_png.py` (PNGs inspected by
eye; overlaps fixed); `npx vitest run tests/content.test.ts` 9 passed; `npm test` 880 passed, 1 skipped; `npm run lint` pass. Every source
URL answered 200.

**Manual**: measure live TTFB from a real client; choose the category; decide between this and
`ssg-isr-nextjs-jithendar-com` (or publish both as a series); review, then set `status`/`publishedAt`.

## Page cache tuning (2026-11-11, owner request "finetune caching")

After the SSG + ISR release (#40): measured the live site, then tuned what was still uncached or unbounded.

- Per-article Open Graph images (`blog|news|projects/[slug]/opengraph-image.tsx`): `revalidate = 300` +
  `generateStaticParams() → []`. Local production build: 194 ms per request → 6 ms after the first.
- `news-sitemap.xml`: per request → ISR, `revalidate = 60` (Cache-Control max-age 60, was 600).
- `next.config.ts`: `expireTime: 86400` → `stale-while-revalidate=86100` (was a year); `icon.svg` Cache-Control
  `public, max-age=86400, stale-while-revalidate=604800` (was max-age=0).
- Warm-up also renders `/feed.xml`, `/news/feed.xml`, `/search-index.json`.
- Metrics `jithendar_page_cache_*` and `jithendar_page_warmup*` (lib/metrics.ts `renderPageCache`, `recordPageWarmup`);
  Grafana Overview row "ISR page cache" (hit ratio, cached pages, memory, failed warm-up pages, lookups/s, clears and
  warm-ups).

**Commands → result**: `npm test` 879 passed, 1 skipped; lint, typecheck, `next build` pass (OG images `●`,
news-sitemap `○` 1m/1d); `scripts/check-dashboards.py` OK. Standalone server on PostgreSQL 18: OG MISS 194 ms then HIT
6 ms; news-sitemap HIT; `/blog` sends `s-maxage=300, stale-while-revalidate=86100`; startup warm-up 7 pages incl. feeds;
`/metrics` exposes the new series.

**Not in this repo**: Istio's response compression (EnvoyFilter in the miniKube repo) drops the ETag on compressed
responses, so browsers cannot get 304s for HTML; keeping weak ETags there would save bandwidth on repeat visits.
Live TTFB cannot be measured from the agent sandbox (its HTTPS proxy adds 0.3–0.7 s); measure from a real client.

## SSG + ISR for public pages (2026-11-11, owner request)

Public pages were `force-dynamic` (rendered from Postgres on every request; production TTFB 0.48–1.03 s, `Cache-Control:
private, no-store`), against D-6 "static-first". They are now ISR pages served from an in-memory page cache, cleared on
every replica when anything they show changes. See `docs/CONTENT_MODEL.md` "Rendering and caching (SSG + ISR)".

- `cache-handler.mjs` (+ `.d.mts`): custom `cacheHandler`, `cacheMaxMemorySize: 0`. Generation counter on globalThis, so
  a cache-bus message (outside any request, where `revalidatePath` throws) can clear it; a render that started before a
  clear is not stored; LRU by bytes (`PAGE_CACHE_MAX_MB`, 64). `isrFlushToDisk` removed (no effect with a custom handler).
- `src/lib/page-cache.ts`: clears on bus kinds content/categories/settings/integrations (not practice); imported by
  `instrumentation.ts`. `src/lib/warm.ts` `startPageWarmup`/`warmPages`: renders every sitemap URL after start and 10 s
  after each clear (127.0.0.1, 2 at a time; `PAGE_WARMUP=false`).
- 24 public routes: `revalidate = 300`; dynamic ones `generateStaticParams() → []`. Build: content comes from the bundled
  MDX during `next build` (no database); that output is never served (the handler starts empty).
- Root layout no longer opts every page out: `getSiteConfig()` reads the appearance-preview cookie only in draft mode,
  which `/api/admin/appearance/preview` now enables/disables. Contact form: signed-in check moved to the browser.

**Commands → result**: `npm run lint`, `npm run typecheck`: pass. `npm test`: 873 passed, 1 skipped (new
`tests/page-cache.test.ts`, 39 tests; `site-config.test.ts` mock gains `draftMode`). `next build` (APP_ENV=production, no
database): pass, public routes `○`/`●` with 5m revalidate. Standalone server on PostgreSQL 18: first render 0.49 s, then
cache hits 5–9 ms; startup warm-up renders the sitemap; an edit through `/api/v1/posts` shows on the next request, an
unpublish 404s at once; two replicas over Redis: an edit on one is served fresh by the other on its next request;
draft-mode requests render per request and are not stored.

**Open / manual**: none required. Optional: set `PAGE_CACHE_MAX_MB` if the site grows past ~64 MB of rendered pages.
Direct SQL edits are not seen until 300 s or a pod restart.

**Article**: `content/blog/ssg-isr-nextjs-jithendar-com.mdx` (`status: review`) explains the change; notes and the
facts to re-check in `docs/knowledge-sharing/ssg-isr/README.md`. Manual: deploy, re-measure live TTFB, review, publish.

## Cache bus: cross-replica cache invalidation over the shared Valkey, pub/sub only (2026-11-10, owner request)

Edits now reach both replicas within about a second instead of up to the cache TTL. `src/lib/cache-bus.ts` has its own
publisher and subscriber connections for a new variable, `CACHE_BUS_REDIS_URL` (Secret
`redis-site-cachebus-credentials`, key `uri`, explicit `env` entry with `optional: true`); `REDIS_URL` stays unset, so
sessions, rate limits and API keys stay in Postgres. No data in Valkey: messages are `{kind, origin}`. Valkey down or
unset = TTL-only caches as before; requests never wait on it. 5-minute PING keeps quiet connections inside HAProxy's and
Envoy's 1 h idle timeouts; SUBSCRIBE is redone on every reconnect and retried with backoff if refused.
`getRedis()` is unchanged; the unused `getRedisSubscriber()` is removed. Metrics `cache_bus_{published,received}_total{kind}`,
`cache_bus_errors_total{role}`, `cache_bus_connected{role}`; System status row "Cache bus (Valkey pub/sub)" (never
"down"; `/api/health` does not look at it); alert `CacheBusDisconnected` (warning) in new source
`docs/cache-bus/prometheus-alerts.yml` (added to `scripts/build-alerts.py`); Overview dashboard row "Cache bus & shared
Valkey". Manifests: env entry and an additive NetworkPolicy `jithendar-com-cache-bus` (namespace `redis`, Valkey pods,
pod port 6380 only). Handoff: `docs/redis-site-cachebus.md` (Terraform for the miniKube repo, ACL check, rollback).

- **Files:** `src/lib/{cache-bus,redis,health,metrics}.ts`, `tests/{cache-bus,cache-bus-env,cache-bus-redis,health-redis}.test.ts`,
  `.env.example`, `docs/{redis-site-cachebus,DEPLOYMENT,OBSERVABILITY}.md`, `docs/cache-bus/prometheus-alerts.yml`,
  `docs/seo/alerts-for-minikube-repo.yaml` (regenerated), root `minikube/{30-jithendar-com.yaml,kustomization.yaml,README.md}`,
  `scripts/build-alerts.py`, `services/grafana/jithendar-com-overview.json`. No new dependency (ioredis 6.0.0 was installed).
- **Checked:** `npm run lint` (pass), `npm run typecheck` (pass), `npm test` (73 files passed, 1 skipped; 832 passed,
  1 skipped: the real-server test, which needs its env vars), `npm run build` (pass); `tests/cache-bus-redis.test.ts`
  against a local `redis-server` 8.10.2 with the proposed ACL user and the real ioredis client: 200 invalidations
  p50 1.35 ms, p99 1.54 ms, max 1.82 ms (one process, loopback, ~1 ms polling resolution); back 0.42–0.50 s after
  `CLIENT KILL USER site-cachebus`; with the server down at start, broadcast returned in < 20 ms, 2 warnings in 3 s,
  connected 3.7 s after the server came up. ACL on Redis 8.10.2: WHOAMI, PUBLISH `jithendar:*` allowed; other
  channels, SET/GET/KEYS/SELECT/INFO/CONFIG/FLUSHALL/CLIENT LIST denied. Memory: 2.3 KB per connection (`tot-mem`),
  13 KB `used_memory` for four. `scripts/manifests.sh site | python3 scripts/ci-app-manifests.py` (pass, the new
  NetworkPolicy is a CI-applied kind); `kubectl create --dry-run=client` of the rendered site group with
  `KUBE_CONTEXT=mk4` (pass, all 22 objects); `scripts/build-alerts.py --check` (pass); `scripts/check-dashboards.py` (pass).
- **Read-only on mk4 (2026-11-10):** HAProxy `timeout tunnel 1h` present in `valkey-0`; `maxmemory 512mb`,
  `volatile-lru`; 2 Valkey pods (not 3 as in the article); exporter series present: memory used/max (19 MB / 512 MB),
  evicted keys 0, hits/misses, connected clients (21 + 6), pub/sub channels; no per-ACL-user client series; no
  Postgres exporter.
- **Not checked:** `promtool check rules` (Docker not running locally; CI runs it); Valkey 9.1 itself (ACL and memory
  were measured on Redis 8.10.2); anything on mk4 with the new tenant (needs the miniKube Terraform first);
  the Grafana panels against live Grafana.
- **Phase 5 (rate limits to Valkey): not needed.** `pg_stat_user_tables` for `rate_limit` (read-only, primary
  `postgres-cluster-1`, counters since its start at 2026-11-10 08:55 UTC, about 8 h): 38 inserts, 261 updates (all HOT),
  33 deletes, 5 live and 25 dead tuples, 3 autovacuums, 80 kB. About 41 writes/hour. A week of production data does
  not exist yet (rate limits moved to Postgres on 2026-11-09; no Postgres exporter keeps history). Re-measure after a week.
- **Manual (owner):** the Terraform in `docs/redis-site-cachebus.md` in the miniKube repo, `terraform apply`, check the
  Secret, `KUBE_CONTEXT=mk4 ./deploy.sh`, the ACL check there; copy the regenerated alerts file into the miniKube repo;
  optionally the exporter client-list change described there.
- **Deviations from the brief:** ACL user `site-cachebus` (tenant keys cannot contain `_`, and the key names the Secret);
  `+acl|whoami` added so the requested check works; rule order `-@all` first; `CACHE_BUS_REDIS_URL` falls back to
  `REDIS_URL` when only that is set (keeps the previous behaviour of such setups; production sets neither today).

## Push MDX drafts through the API, no image build (2026-11-06, owner request)

New `scripts/push-post.ts` (`npm run push-post -- <file.mdx>… [--dry-run] [--update-live]`) sends
`content/{blog,news,projects}/*.mdx` to the live site via the existing `/api/v1/posts` (API key with posts:read +
posts:write): new slugs become drafts, drafts/review posts update in place, live posts only with `--update-live`
(status never changes). Never publishes. Refuses posts whose `/images/…` files are not on the site yet. Docs:
`docs/EDITOR.md` "Sending MDX files without a build". `tsx` 4.23.15 pinned as a direct devDependency (it was
already installed through drizzle-kit; lockfile only gains `dev` flags).

- **Checked:** `tests/push-post.test.ts` (5 tests, real API handlers on PGlite: create, update, live skip and
  `--update-live`, dry run, image gate, validation errors); `npm run lint`, `npm run typecheck`, `npm test`
  (45 files, 458 passed), `npm run build` (pass); `--dry-run` against https://jithendar.com for two real articles (no key, so no lookup).
- **Not checked:** a real push to production: needs an API key the owner creates in Admin → API keys.
- **Open:** media upload has no API, so new images still need Admin → Media or a build.

## Grafana dashboards in this repo; k8s/ is now minikube/ (2026-11-04, owner request)

**Dashboards.** New top-level `grafana/` (README, kustomization → ConfigMap `monitoring/grafana-dashboards-jithendar`)
holds the new **Jithendar.com · Observability** dashboard (metrics, logs and traces on one page; requests table from
Loki completion lines → trace panel and trace log lines by trace id) plus Overview and Logs, moved from tools. In
tools: the `grafana` Argo app reads `jithendar.com.git` `grafana/` as a fourth source (project `mk-observability`
allows the repo); Jaeger data source `jaeger` with toggle `jaegerEnableGrpcEndpoint` (Jaeger 2.22 serves only
`/api/v3`; checked live); Loki `TraceID` now opens traces in Grafana; alert `TraceSpansLost` fixed (it errored on
every evaluation, see OBSERVABILITY.md). Check: `scripts/check-dashboards.py`, workflow `grafana-dashboards.yml`.

**Layout.** `k8s/` → `minikube/`, flat: `practice-executor/NN-*.yaml` → `minikube/practice-executor-NN-*.yaml`,
`db-access/*` → `minikube/db-access-NN-*.yaml` + `DB_ACCESS.md`; their kustomizations are gone (one per folder), so
`scripts/manifests.sh site|practice-executor|db-access` prints a group for `kubectl … -f -`. Updated: `deploy.sh`,
all three workflows, setup/enable scripts, dependabot (`/minikube`), docs. Dated entries below keep the old paths.

- **Checked:** every query of the three dashboards against live Prometheus/Loki/Jaeger on mk4 (all parse; empty
  only where the value is really zero), including the escaped route `/blog/[slug]` and an empty trace id; the three
  groups render the same objects as before (34/21/12); `kubectl diff` against mk4: only one blank line in a CEL
  expression of `practice-sandbox-pods` (kustomize had folded it differently); filter script on all groups;
  actionlint, shellcheck; tools `validate.py --external-charts` and pytest (242 passed).
- **Not checked:** the dashboards inside a running Grafana (table transformations, links, trace panel through the
  plugin's `/api/v3` path; the plugin's response types match Jaeger's JSON on reading, but running its code was
  blocked); nothing deployed or synced.

## Database access through code (2026-11-04, owner request)

`deploy-minikube.yml` now also applies `k8s/db-access/` (skipped with a notice until CI's Role has the TCP-route
kinds) and upserts the DNS-only record `db.jithendar.com` via `scripts/cloudflare-dns-record.sh` when secret
`CLOUDFLARE_DNS_TOKEN` exists. Privileged one-time steps (Traefik PROXY protocol, host HAProxy, `jithendar_remote`
login, CI Role update, first run) are `scripts/enable-db-access.sh`, run once from the Mac.

- **Checked:** actionlint, shellcheck on all new scripts; render of all three folders; server dry-run as
  `github-ci-applier` (k8s/ and practice-executor pass; db-access is forbidden for MiddlewareTCP/IngressRouteTCP/
  TLSOption until the Role is re-applied, as designed).
- **Not checked:** the Cloudflare script against the real API (no token here); `enable-db-access.sh` end to end.

## CI deploy of manifests to minikube (2026-11-04, owner request)

New `.github/workflows/deploy-minikube.yml` (existing workflows unchanged): plan on PRs, apply on `master` when
`k8s/**` changes and `MINIKUBE_DEPLOY=true`. Only application kinds in namespace `jithendar`
(`scripts/ci-app-manifests.py`); RBAC, Secrets, ServiceAccounts, quotas and cluster-scoped objects stay manual. New
ServiceAccount `github-ci-applier` (`k8s/85-ci-applier.yaml`, in the kustomization), kubeconfig template
`.github/jithendar-ci-applier.yaml`, setup `scripts/setup-ci-applier.sh`; docs in DEPLOYMENT.md.

- **Checked:** filter on both renders (30 applied, 21 held back, unknown kinds and other namespaces exit 2); server
  dry-run and diff of the exact files with the owner's context (only pending change: `strip-trace-headers`);
  applier RBAC server dry-run; workflow YAML parses; `bash -n` on the setup script.
- **Not checked:** the workflow on GitHub, and the Role as the ServiceAccount itself (it does not exist until
  `scripts/setup-ci-applier.sh` runs; the script dry-runs every object as the ServiceAccount before storing the
  token). actionlint and shellcheck pass on the workflow and setup script.

## Database access from the Mac and the Hetzner host (2026-11-04, owner request)

Adminer at `https://jithendar.com/db/` and PostgreSQL at `db.jithendar.com:443` (a path cannot carry the PostgreSQL
protocol), both IP-allowlisted to 122.177.247.138 and 46.224.38.14. Not applied; order and checks in
`k8s/db-access/README.md`.

- **Found:** Traefik saw every client as `192.168.49.2` (HAProxy TCP forwarding + kube-proxy NodePort SNAT), so IP
  allowlists, site logs and per-IP rate limits all saw one address. Fix in `tools`: Traefik
  `proxyProtocol.trustedIPs: 192.168.49.0/24`, HAProxy `send-proxy-v2` (script refuses to run before Traefik).
- **Files:** `k8s/db-access/` (kustomization, allowlist, adminer, postgres-tls, README), `scripts/create-db-remote-user.sh`,
  `k8s/README.md`; `tools/deploy/minikube/traefik/values.yaml`, `README.md`, `deploy/minikube/expose-ingress.sh`.
- **Checked:** server dry-run of `k8s/db-access` (12 objects); Traefik chart 42.0.0 renders the proxyProtocol flags;
  `bash -n` on both scripts; the role SQL on a throwaway PostgreSQL 17 (create, rotate, read/write, no DDL).
- **Not checked:** PROXY protocol on the live host (no SSH key for root@jithendar.com from this Mac), Traefik's
  PostgreSQL STARTTLS/ALPN handling, Adminer under `/db/` on the real image.

## Observability review + draft article (2026-11-04, owner request)

Reviewed logs, traces and metrics against the live mk4 cluster (read-only), fixed what was verified, and drafted
`content/blog/logging-tracing-observability-jithendar-com.mdx` (`status: review`). Nothing committed or deployed.
Details and runbooks: `docs/OBSERVABILITY.md` ("Review fixes", "Runbooks").

- **App:** `src/lib/tracing-config.ts` (new: sampler without health probes or remote sampling flags, outgoing span
  names `<kind> <METHOD> <host>`, `traceparent` to the practice executor only), `src/instrumentation.ts`,
  `src/lib/request-log.ts` (`isHealthProbe`, `loggedPath`), `src/proxy.ts`; `tests/tracing-config.test.ts`.
- **Cluster manifests:** `k8s/40-middlewares.yaml` (`strip-trace-headers`), `k8s/60-ingress.yaml`, `k8s/README.md`.
- **Executor:** `executor/app/main.py` (trace id on audit lines), `executor/tests/test_executor.py`.
- **tools repo:** Alloy route/outcome patterns (mk4 + EKS copy), collector metrics listener, Jaeger config
  (`jaeger/jaeger.yaml`, `kustomization.yaml`, `max_traces: 5000`, 384Mi), Prometheus jobs and alerts, dashboards,
  observability README runbooks.
- **Figure:** `docs/knowledge-sharing/jithendar-com-observability/diagrams/` (`.drawio`, builder, PNG script) →
  `public/images/jithendar-com-observability/`.
- **Commands:** `lint`, `typecheck` pass; `npm test` 449 passed; `npm run build` passes (after deleting
  `.next/cache/turbopack`); executor pytest 19 passed; tools pytest 241 passed, 4 skipped (the real-collector test
  needs an `otelcol` binary, not run); all alert expressions evaluated on live Prometheus; `kubectl diff -k k8s`
  shows only the middleware and annotation. Local `next start` checks: no spans for `/api/health`, a `-00`
  traceparent still traced, 20/20 requests 200 with the trace endpoint unreachable, reset token redacted.
- **Not validated:** the collector, Jaeger and Alloy configs were not run with their real binaries (running
  downloaded binaries was not permitted); NetworkPolicy enforcement on 9464 was not tested from a denied pod.
- **Open:** `tests/error-handling.test.ts` prints an unhandled PGlite `ENOENT` (`.data/pglite`) when run alone; it
  predates this change. `METRICS_TOKEN` is in the Secret and DEPLOYMENT.md but unused.

## Draft article: Mermaid diagrams on jithendar.com (2026-11-03, owner request)

`content/blog/mermaid-diagrams-on-jithendar-com.mdx`, `status: review`. Explains what Mermaid is, why it suits a technical blog, and how the Mermaid change below was built, with 5 Mermaid diagrams. Nothing published or committed. **Publish only after the Mermaid change is deployed.**

- **Files:** the article; `docs/knowledge-sharing/mermaid-diagrams/README.md` (SEO metadata, sources, validation).
- **Commands:** all 5 diagrams render in headless Chrome with Mermaid 12.2.0, light and dark, no `<script>` in the SVG. `content`, `links` and `editor-workflow` tests: 56 passed (after shortening the description to fit the 160-character limit).
- **Open:** category `devops-sre` is a placeholder.

## Mermaid diagrams in articles (2026-11-03, owner request)

A ```` ```mermaid ```` fence in a post or page now shows as a diagram. Uncommitted, not deployed.

- **How:** the server still sends the Shiki-highlighted source, labelled "Mermaid" (readers without JavaScript and crawlers get the text). In the browser, `MermaidBlock` loads the `mermaid` library with a dynamic import, so only pages with a diagram download it, and draws the SVG with a "Show source" toggle. It follows the site's light/dark theme. `securityLevel: "strict"` sanitises labels and disables click handlers. If the source does not parse, the code block stays as it is.
- **New dependency:** `mermaid` 12.2.0, pinned. Justification: no existing dependency draws diagrams. Rendering on the server instead (`rehype-mermaid`) would need a headless browser in the image and in CI.
- **Files:** `src/components/MermaidBlock.tsx` (new), `src/components/CodeBlock.tsx` (routes `mermaid` fences), `src/app/globals.css` (`.mermaid-diagram`), `src/lib/code-languages.ts` (label), `tests/features.test.tsx` (server output for a mermaid fence), `package.json`, `package-lock.json`.
- **Commands:** `typecheck` passes, `lint` clean, `build` succeeds. `npm test`: 427 passed, 2 failed with 30 s timeouts. The 4 test files that timed out across runs (`api-keys`, `article-route`, `responsive-content`, `setup-action`) pass when run alone (17/17). Both diagrams in `learning-terraform-real-project-tools-repository.mdx` rendered in headless Chrome with Mermaid 12.2.0 and these settings, with no `<script>` in the SVG.
- **Not verified:** a real article page in a browser (no local database here).
- **Open:** the admin editor's preview (`/api/admin/preview` → `src/lib/mdx/html.ts`, an HTML string, not React) still shows the highlighted source, not the diagram.

## Draft article: Learning Python through real projects (2026-11-03, owner request)

`content/blog/python-tutorial-beginners-real-projects.mdx`, `status: review`, written against moks `ef6908a` and roboshop-ai `c81e85a`. Nothing published or committed. No application code changed.

- **Files:** the article, `docs/knowledge-sharing/python-tutorial/` (README with SEO metadata, files used, validation, gaps; `verify_article.py`).
- **Commands:** `verify_article.py` passes (29 verbatim excerpts, 45 example outputs matched, Python 3.11.9). MOKS tests for the quoted code: 51 passed on a throwaway PostgreSQL. `content`, `editor-workflow` and `links` tests pass alone, after two fixes: an indented code line under a list item broke the editor round trip, and `/python-practice` is now plain text because the link checker does not know the route. Full `npm test` had one 30 s timeout in a different unrelated test on each of three runs, while another session was editing `CodeBlock.tsx` and `package.json`. `lint`, `typecheck` and `build` not run: no application code changed.
- **Open:** category is a `devops-sre` placeholder; tracebacks not checked on Python 3.12; gaps listed in the package README.

## Draft article: Advantages of TypeScript over Python and Go (2026-11-04, owner request)

`content/blog/typescript-advantages-over-python-and-go.mdx`, `status: review`, written against jithendar.com `be1287a`. Nothing published or committed. No application code changed.

- **Files:** the article; `docs/knowledge-sharing/typescript-advantages/` (README with SEO metadata, FAQs, internal links, files used, validation, author checks; `examples/`; `verify_examples.py`).
- **Commands:** `verify_examples.py` passes 29 checks (identical output in TypeScript on Node 26.13.0, Python 3.15.2 with Pydantic 2.14.2 and Go 1.27.3; `tsc` 6.0.3 and mypy 2.4.1 `--strict` errors match the article; TypeScript route streams from a FastAPI service; all 12 code blocks match their sources). Front matter passes `collectionSchema("blog")`, editor round trip lossless, `links` test passes, 23 source URLs return 200. Lint, typecheck and build not run: no application code changed.
- **Open:** category `ai-engineering` is a placeholder; FAQs are in the README, not the article body; no Go article exists to link to.

## Draft article: Python vs Go vs TypeScript (2026-11-03, owner request)

`content/blog/python-vs-go-vs-typescript.mdx`, `status: review`, written against roboshop-ai `c81e85a`, jithendar.com `f12f8cc`, moks `74a097d` and tools `387bd30`. Nothing published or committed. No application code changed.

- **Files:** the article; `docs/knowledge-sharing/python-vs-go-vs-typescript/` (README with SEO metadata, files used, validation and limitations; `verify_examples.py`).
- **Commands:** `verify_examples.py` passes (99 programs on CPython 3.11.9, Go 1.27.3 with `-race` and Node 26.13.0 match their `Output:` comments; 1 expected Go compile failure; pytest, `go test -race` and Vitest suites pass; `gofmt`/`go vet` clean; mypy `--strict`; `tsc` 6.0.3 and 7.0.2 strict with `erasableSyntaxOnly`; 10 project excerpts match their commits). RoboShop currency service `go test -race` 8/8. `npx vitest run`: 433 passed. Front matter validated against `articleFrontmatter`. Lint, typecheck and build not run: no application code changed.
- **Open:** category `ai-engineering` is a placeholder; Python examples not run on 3.12+; confirm Mermaid rendering is deployed (one diagram).

## Draft article: Python vs TypeScript (2026-11-03, owner request)

`content/blog/python-vs-typescript.mdx`, `status: review`, written against jithendar.com `dc249e8`, moks `ef6908a` and roboshop-ai `c81e85a`. Nothing published or committed. No application code changed.

- **Files:** the article; `public/images/python-vs-typescript/typescript-python-architecture.svg`; `docs/knowledge-sharing/python-vs-typescript/` (README with SEO metadata, files used, sources, validation and limitations; `verify_examples.py`).
- **Commands:** `verify_examples.py` passes (44 example groups run on CPython 3.11.9 and Node 26.13.0 and match their `Output:` comments; mypy; `tsc` 6.0.3 and 7.0.2, strict, with and without `noUncheckedIndexedAccess`; 9 project excerpts match their commits). `npx vitest run`: 428 passed, 1 `article-route` timeout under load that passes alone (8/8). Lint, typecheck and build not run: no application code changed.
- **Open:** category `ai-engineering` is a placeholder. Python examples were not run on 3.12+ (only 3.11 is installed here). `/python-practice` is linked as an absolute URL because the link checker does not know the route.

## Draft article: Learning TypeScript through jithendar.com (2026-11-03, owner request)

`content/blog/learning-typescript-real-project-jithendar-com.mdx`, `status: review`, written against this repository at `dc249e8`. Nothing published or committed. No application code changed.

- **Files:** the article, `docs/knowledge-sharing/typescript-tutorial/` (README with SEO metadata, files used, validation, gaps; `verify_article.py`).
- **Commands:** `verify_article.py` passes (77 blocks; 36 TS/TSX examples compiled with TypeScript 6.0.3). `npm test` 425 passed in 42 files, after one fix: the editor round trip first failed on a paragraph starting with inline `<p>` code. `npm run typecheck` passes; `npm run lint` is clean. `build` not run: no application code changed, and the MDX compile was checked directly.
- **Open:** category is a `devops-sre` placeholder (no web-development category exists). Six implementation gaps are listed in the package README, including deprecated `React.FormEvent` in 7 files and the link checker not knowing `/python-practice`.

## Python practice platform (2026-11-02, owner request)

`/python-practice`: role-based Python practice and interview preparation, plus a sandboxed code runner. Uncommitted. **Code execution is built but off**: mk4 has no gVisor runtime yet. Docs: `PYTHON_PRACTICE.md`, `PYTHON_PRACTICE_EXECUTOR.md`.

- **Owner decisions:** Postgres instead of the prompt's MongoDB; build the executor for gVisor and ship it switched off; treat prompt sections 1–14 as the full spec (the prompt was cut off in §14); deliver everything in one run.
- **Web (`www/`):** migration `0010_python_practice.sql` and schema; `lib/practice/*` (catalog, seeder, evaluator, submissions, sessions, progress, adaptive, daily, achievements, dashboard, profile/export, admin, settings, AI tutor); `/api/practice/*`; pages under `app/python-practice/`; admin under `app/admin/practice/`; components in `components/practice/`. Small edits: login `?mode=signup`, admin nav, audit severities, cache-bus kind, scheduler sweep, start-up seeding, `next.config.ts` no-store for `/api/practice`.
- **Content:** 20 roles, 57 topics, 100 original problems (`content/python-practice/`). Expected outputs come from running every reference solution through the real runner (`executor/tools/build_problems.py`), which also checked the hand-written expectations: 4 of mine were wrong and are fixed.
- **Executor (`executor/`):** FastAPI API, Redis queue, dispatcher (one gVisor pod per job), sandbox runner, Dockerfiles. Manifests in `k8s/practice-executor/` (separate from `deploy.sh`), NetworkPolicy egress added to `k8s/30-jithendar-com.yaml`, scripts `install-gvisor-mk4.sh`, `verify-practice-sandbox.sh`, `create-practice-executor-secrets.sh`, workflow `ci-practice-executor.yml`.
- **New dependencies:** `codemirror`, `@codemirror/{lang-python,state,view,commands,language}` (Monaco has no mobile support) and `@aws-sdk/client-bedrock-runtime` (Bedrock tutor; same SDK family as S3/SES).

**Commands run → result**
| Command | Result |
|---|---|
| `npm run lint` | pass (clean) |
| `npm run typecheck` | pass |
| `npm test` | pass: 42 files, 423 tests (21 new in `tests/practice.test.ts`) |
| `APP_ENV=production npm run build` | pass |
| `pytest` (executor, scratch venv, Python 3.11) | pass: 17 tests |
| `executor/tools/build_problems.py` | pass: 100 problems, 423 test cases |
| `next dev` smoke test as a guest | pages 200; `/dashboard` → 307 to `/login`; guest API calls → 401 `auth_required`; no solution code in problem HTML |
| `kubectl apply -k k8s/practice-executor --dry-run=server` | RuntimeClass and ValidatingAdmissionPolicy accepted. Namespaced objects not checked: their namespaces don't exist yet |
| Docker image builds (executor, sandbox) | **Not run.** The Docker daemon isn't running on this Mac; CI builds them |
| `install-gvisor-mk4.sh`, `verify-practice-sandbox.sh` | **Not run.** They change cluster nodes, which the owner runs |

**Open issues**
- Hidden tests and solutions of the seed problems are in this public repository: hidden in the product, not secret. Add private hidden tests in the admin where that matters.
- `catalog.generated.json` was generated with Python 3.11; CI regenerates it with 3.13 and fails if anything differs.
- The "practice time" metric is an estimate from activity gaps (definition shown on the dashboard).
- The header menu is admin-configured: add a "Python practice" link in Admin → Appearance.

**Manual configuration required (owner):** the six steps in `PYTHON_PRACTICE_EXECUTOR.md` → "Turning it on" (gVisor on every node, ECR repositories and CI push rights, apply manifests and secrets, verify, site secret, admin switch). The AI tutor needs a provider, model and key in Admin → Python practice → Settings.

## Draft article: FastAPI and FastMCP (2026-11-01, owner request)

`content/blog/fastapi-and-fastmcp-ai-projects.mdx`, `status: review`, four figures, written against `roboshop-ai` c81e85a and `moks` ab99cf7. Nothing published or committed. No application code changed.

- **Files:** the article, `docs/knowledge-sharing/fastapi-fastmcp/` (README, evidence map, editorial checklist, `verify_article.py`, `diagrams/`), `public/images/fastapi-fastmcp/`.
- **Commands:** `npm test` 401 passed; lint clean; `verify_article.py` passes. `typecheck` and `build` not run, because no TypeScript changed.
- **Open:** SVG and PNG files are rendered by `build_diagrams.py`, not exported by draw.io. Published-page discrepancies are listed in `editorial-checklist.md`.

## Draft project page: MOKS (2026-11-01, owner request)

`content/projects/moks.mdx`, `status: review`, checked against moks ab99cf7 and the EKS cluster. Not published or committed. Open items are in the page's `<Todo>`, including `usernamePassword.sh` tracked in the public moks repository and the missing LICENSE. The RoboShop series now uses the `:::figure` directive for captions.

## Draft series: RoboShop AI knowledge sharing (2026-11-01, owner request)

Four review drafts, nine figures and five editable draw.io files, written against `roboshop-ai` c81e85a. Nothing published or committed.

- **Files:** `content/blog/roboshop-ai-{architecture,gateway,mcp-server,shopping-agent}.mdx`, `docs/knowledge-sharing/roboshop-ai/` (README, evidence map, editorial review, `verify_series.py`, `diagrams/`), `public/images/roboshop-ai-series/`.
- **Commands:** `npm test` 399 passed; lint, typecheck and production build pass; `verify_series.py` passes. Details and the service test results are in section 3 of `docs/knowledge-sharing/roboshop-ai/editorial-review.md`.
- **Open:** SVG and PNG files are rendered by `build_diagrams.py`, not exported by draw.io, because the draw.io desktop download was refused by the session's permission policy. The `.drawio` files have not been opened in draw.io. No real model was called. Author decisions are listed in the editorial review.
- **Found:** a visual-editor bug where a paragraph starting "No. " becomes a list item. Not fixed.

## Article update: How We Implemented RAG and Skills in MOKS (2026-11-01, owner request)

**What changed**
- `content/blog/moks-rag-and-skills-design.mdx` rewritten against moks `9c150e9`. Same slug, `status: review`, not published. The live post is in Postgres, so the owner pastes this into the editor.
- Two Mermaid sources in `docs/diagrams/moks-rag-skills/`, rendered with mermaid-cli 11.4.2 to `public/images/moks/moks-rag-{knowledge-flow,skills-runtime}.svg`. The older SVGs stay because the live post uses them.
- `VERIFICATION.md`, `article_trace_test.py`, `trace-summary.txt` and `trace-probes.txt` in the same folder. `docs/CONTENT_AUDIT.md` row 7 marked drafted.

**Commands → result**: `vitest` 395 of 395 passed; article compiled and rendered through `compileMdx`. MOKS backend from a clean export: 835 passed, 3 failed (terminal chart tests), 4 skipped. Lint, typecheck and build not run (content and static assets only).

**Open**: four gaps listed in the article are unfixed in MOKS (citation existence only, freshness labels with no prompt rule, prompt truncation of passages, no knowledge effect in rule-based reports). No MOKS code changed.

## Content audit, Batch 1 (2026-11-01, owner request)

**What changed** (uncommitted, nothing published)
- `docs/CONTENT_AUDIT.md`: inventory, plan, SEO fields, redirects, open questions and validation.
- Rewrote `content/blog/deploy-roboshop-ai-amazon-eks.mdx` and `content/blog/roboshop-ai-microservices.mdx` (which absorbs `-architecture`), both `status: review`.
- Replaced `content/projects/jithendar-com.mdx` with `content/projects/nextjs-site-on-kubernetes.mdx`, matching the live slug.
- New diagrams `roboshop-ai-eks-services.svg` and `roboshop-ai-eks-delivery.svg`, with `.mmd` sources and two functions in `build_diagrams.py`.
- `tests/pages-media.test.ts`: title assertion follows the new article title.

**Commands → result**: `npm test` 394 passed / 1 failed (`article-route` future-post: fixture date 2026-11-01 has passed; unrelated, fails CI until moved); lint, typecheck and production build pass. Full table in `docs/CONTENT_AUDIT.md` section 10.

**Open**: live posts are in PostgreSQL, so approved drafts must be applied in the editor (audit section 6). Owner decisions are in audit section 7. Batches 2 and 3 wait for editorial review.

## Draft article: LangChain vs LangGraph for an SRE agent (2026-11-01, owner request)

**What changed**
- New `content/blog/langchain-vs-langgraph-sre-agent-moks.mdx` (analysis, `status: draft`; not published), written against moks commit `9c150e9`. The requested title changed because MOKS installs `langchain-core`, not `langchain`.
- Two Mermaid diagrams: sources in `docs/diagrams/moks-langgraph/*.mmd`, rendered with mermaid-cli 11.4.2 to `public/images/moks/moks-langgraph-*.svg`.
- `docs/diagrams/moks-langgraph/VERIFICATION.md`, plus the trace test and its output.

**Commands → result**: `vitest` 3 failed / 392 passed; the same 3 fail without this article (`article-route` future-post, `editor-workflow` deploy-roboshop-ai-amazon-eks, `pages-media` bundled posts). A fourth `article-route` test timed out once and passes alone. Lint, typecheck and build not run (content and static assets only).

**Manual steps**: review the `<Todo>`; publish `moks-rag-and-skills-design` first or remove the links to it; set `status`/`publishedAt`.

## Draft article: MOKS RAG and skills design (2026-10-31, owner request)

**What changed**
- New `content/blog/moks-rag-and-skills-design.mdx` (analysis, `status: review`; never published by this change), reviewed against moks commit `9b94516`. Includes the design-questions section the owner wants for interview preparation.
- Four diagrams in `public/images/moks/moks-*.svg`, generated by `docs/diagrams/moks-rag-skills/build_diagrams.py` (stdlib; reuses the RoboShop generator's helpers). This one has no Mermaid copies: the script is the editable source.

**Commands → result**

| Command | Result |
|---|---|
| moks backend `pytest` at `9b94516` (local PostgreSQL 17, Python 3.11) | 829 passed, 4 skipped |
| moks RAG and skills eval gates | all pass; recall@5 1.0 on 11 synthetic documents, keyword mode |
| `npm test` | pass (41 files, 394 tests) |
| `npm run lint` / `npm run typecheck` / `npm run build` | pass |
| Local preview (`CONTENT_PREVIEW=true`) | article 200 with the preview badge, 4 figures, 2 tables; SVGs served as `image/svg+xml`. Only warning: no local site-config database, so defaults were used |
| Diagram inspection | SVGs pass `xmllint`; each rendered with macOS Quick Look and checked for overlaps |

**Manual steps (owner)**
1. Review the `<Todo>`, update the proof section if Pinecone, a chat model or the lab have since run on mk4, add commentary, set `status`/`publishedAt`.

## Draft articles: RoboShop AI on Amazon EKS — system design + deployment guide (2026-10-30, owner request)

**What changed**
- New `content/blog/roboshop-ai-eks-system-design.mdx` (analysis) and `content/blog/deploy-roboshop-ai-amazon-eks.mdx` (tutorial), both `status: review` (visible only in `npm run preview`; never published by this change). Written against roboshop-ai commit `692e72d` plus its uncommitted `deploy/eks/` folder, which is the authoritative configuration; the articles link to it instead of copying files.
- Eight diagrams in `public/images/roboshop-eks/eks-*.svg`, copied from `roboshop-ai/deploy/eks/diagrams/svg/` (generated there by `build_diagrams.py`, stdlib; Mermaid sources beside it). 720 px wide, `<title>` + `<desc>` on each, alt text and captions in the articles.

**Commands → result**
| Command | Result |
|---|---|
| `npx vitest run tests/content.test.ts tests/links.test.ts tests/editor-workflow.test.ts` | pass (3 files, 41 tests) |
| `npm test` | pass (40 files, 383 tests) |
| `npm run lint` / `npm run typecheck` | pass |
| `npm run build` | pass |
| Local preview (`CONTENT_PREVIEW=true CONTENT_DIR=content next dev`) | both pages 200 with the preview badge; 8 figures render; SVGs served as `image/svg+xml` |
| Diagram inspection | each SVG rendered with macOS Quick Look and checked for overlaps/clipping; fixed several before copying |

**Manual steps (owner)**
1. Commit/push `roboshop-ai/deploy/eks`, then pin the `tree/master`/`blob/master` links in both articles to that commit.
2. The guide has not been run on AWS: deploy once, record region/date and fixes, then remove the "not yet run" wording.
3. The roboshop-ai licence is "all rights reserved": decide whether readers may deploy their own copy before publishing.
4. Review the `<Todo>` notes, add commentary, set `status`/`publishedAt`.

## Draft article: RoboShop AI microservices, benefits and trade-offs (2026-10-29, owner request)

**What changed**
- New draft `content/blog/roboshop-ai-microservices.mdx` (`status: draft`), written against roboshop-ai commit `8cded0b` (working tree had only doc/script changes). Complements, does not replace, the existing `roboshop-ai-microservices-architecture` draft, which still describes separate `frontend`/`nginx` workloads.
- Four diagrams in `public/images/roboshop-ai/roboshop-ai-{overview,ai-paths,checkout-events,observability}.svg`, generated by `docs/diagrams/roboshop-ai-microservices/build_diagrams.py` (stdlib only); matching editable Mermaid sources beside it. The overview is laid out at 560 px wide for phones.

**Commands**: Mermaid sources parsed and rendered with mermaid-cli 11.4.2; SVGs checked with `xmllint` and inspected in headless Chrome at full size and at a 358 px column; vitest 37 files / 361 tests pass (one editor-fidelity failure fixed by adding blank lines before lists). Lint, typecheck and build not run (content and static assets only).

**Manual steps**: review the `<Todo>`, add commentary, then set `status`/`publishedAt`. The two RabbitMQ reference URLs return 403 to scripted requests and were not fetch-verified.

## Tracing, logs, metrics and Grafana dashboards (2026-10-29, owner request)

**What changed**
- Tracing was already on (Jaeger lists `jithendar-com`); spans are now always recorded so request metrics can be derived from them.
- Metrics (`src/lib/metrics.ts`, no new dependency): per-route request rate/status/latency from Next.js server spans, process and event-loop metrics, email/comment counters, database gauges; served on cluster-internal port 9464.
- Logs: `event` slug, `errorType`/`errorCode`, `route` on request lines, matching the fields the cluster's Alloy pipeline keeps (it drops `msg`).
- Manifests (`k8s/` and `www/deploy/base`): metrics container port, NetworkPolicy rule for Prometheus only, headless Service, Role/RoleBinding for Alloy.
- `tools` repo (platform, synced by Argo CD): Alloy collects namespace `jithendar`; Prometheus job `jithendar-com` (DNS discovery) + 3 alerts; Grafana folder "Jithendar.com" with Overview and Logs dashboards; Loki trace-id links to Jaeger.
- Docs: `docs/OBSERVABILITY.md`.

**Commands**: lint pass; typecheck pass; vitest 37 files / 360 tests pass; production build pass; local `next start`: `/metrics` showed per-route counts after real requests; dashboard queries validated against live Prometheus/Loki (36/36 parse); kustomize renders + server dry-run for `k8s/`; Grafana chart rendered with new values.

**Manual steps**: deploy the site, then push `tools` (see docs/OBSERVABILITY.md → Rolling it out).

## Email provider choice: SMTP, Mailgun, Amazon SES (2026-10-29, owner request)

**What changed**
- Admin → Storage & email → Email: one selector (Disabled / SMTP / Mailgun / Amazon SES); only the selected provider's fields are shown and submitted; the others' settings are kept; no failover (`docs/EMAIL.md`).
- `src/lib/mail.ts`: versioned settings (old SES-only settings read as SES), per-provider validation with field errors, encrypted secrets never returned (empty field keeps the stored one), SES with the server's AWS credentials (SDK default chain) or stored keys incl. temporary keys + session token, Mailgun HTTP API (US/EU) without a new dependency, SMTP with TLS/STARTTLS only, reply-to, "configured" vs "tested", explicit test email to a typed address, secrets redacted from errors/logs/audit, `SMTP_URL` fallback only until an admin saves a choice (and only when it is a valid smtp(s) URL). All transactional email (verification, reset, contact) goes through it. System status reports the active provider without sending.
- Fixed during browser checks: React's automatic form reset after an action cleared typed values on validation errors and reset the provider select (next save turned email off); forms now submit without the reset. All missing-field errors are reported at once.

**Files**: `src/lib/mail.ts`, `src/lib/health.ts`, `src/app/admin/storage/{page,EmailSettings}.tsx`, `src/app/admin/storage/email-actions.ts`, `src/components/admin/ui.tsx`, `tests/mail.test.ts`, `docs/EMAIL.md`, `docs/DEPLOYMENT.md`, `.env.example`.

**Commands**: lint pass; typecheck pass; vitest 36 files / 355 tests pass; production build pass; browser checks (1440px, 390px) 10/10 pass.

**Manual steps**: choose and configure a provider in the admin, then Send test email. Provider-console and DNS steps: `docs/EMAIL.md`. No live provider was tested (no credentials).

## Sign-out, password toggles, discussions, social-login audit, article header (2026-10-29, owner request)

**What changed**
- Sign-out (`docs/AUTH.md`): one `signOutAndLeave()` for every control — server-side session deletion, private browser data cleared, full `replace()` to `/login?signedOut=1`. Mobile admin menu now has Sign out (the sidebar block is desktop-only). `SessionGuard` on admin/account layouts (bfcache reload, session ended elsewhere/expired → login). `no-store` on admin, admin API, comment API and login. Accurate "session expired" vs "not signed in". A race between the guard and sign-out (found in browser checks) is handled by `isSigningOut()`.
- `PasswordInput` with show/hide toggle on all password fields (login, sign-up, setup, admin secrets).
- Discussions (`docs/COMMENTS.md`): replies (2 visible levels), Markdown + preview with server-side sanitising, likes, reports, edit/delete, permalinks, sort + paging, moderation tabs/actions with audit, per-post open/locked/closed, approval and edit-window settings. Replaces `CommentForm`/old `approvedComments`.
- Article page: header spans the reading column plus the right column from `lg` (title 952px vs body 688px at 1440); standfirst stays at reading width; the cover image block is removed (cover still stored, edited, on cards, in Open Graph and Article JSON-LD). The now-unused "Cover image" Appearance toggle was removed (schema field kept).
- Social login audit: already complete (Google/GitHub, PKCE/state/nonce, lowest role, no implicit linking, explicit linking, error messages). No code changes; added tests for comment-anchor return URLs and off-site/protocol-relative refusal.
- Migration `0008_discussions.sql` (additive). New dev dependency `happy-dom@20.14.6` (DOM for the password toggle interaction tests only).

**Files**: `src/lib/{sign-out,comments,comment-markdown,comment-types,session,settings}.ts`, `src/components/{SessionGuard,AccountMenu,Comments,icons}.tsx`, `src/components/ui/PasswordInput.tsx`, `src/components/discussion/*`, `src/components/admin/{AdminNav,ui}.tsx`, `src/app/{account/SignOutButton,account/layout,account/settings/SessionControls,admin/layout,admin/comments/page,login/page,login/LoginForm,setup/SetupForm,admin/storage/page,admin/backups/page,admin/appearance/panels}.tsx`, `src/app/_actions/{comments,public}.ts`, `src/app/api/comments/[postId]/route.ts`, `src/lib/pages/article.tsx`, `src/lib/site-config/schema.ts`, `src/db/schema.ts`, `src/db/migrations/0008_discussions.sql`, `src/app/globals.css`, `next.config.ts`, tests `discussions`, `password-input`, `sign-out`, `social-auth` (+ sign-out/return URL cases), `article-route.test.tsx` (renamed from .ts; cover case), docs `AUTH.md`, `COMMENTS.md`.

**Commands**: lint pass; typecheck pass; vitest 35 files / 345 tests pass; production build pass; browser checks (Chrome, `next start`, 1440px and 390px) 45/45 pass.

**Manual steps**: OAuth clients still need creating (`docs/AUTH.md`); no other configuration. Review comment settings in Admin → Appearance → General → Features before publishing.

**Open**: no password-reset/change-password pages exist (reset emails point nowhere useful); social login not tested against real providers.

## Appearance & site settings (2026-10-29, owner request)

**What changed**
- Admin → Appearance & settings (`/admin/appearance`, admins only): General, Branding, Header, Navigation, Footer, Typography & colours, Homepage, Blog & articles, Media, SEO & integrations, Advanced, Revision history. Details and the full control list: `docs/APPEARANCE.md`.
- Typed, versioned `SiteConfig` (zod) with safe links, plain text, hex colours, bounded values, own-media images, contrast and navigation rules; legacy settings migrated; per-section fallbacks.
- Lifecycle: shared private draft with autosave and conflict detection → preview of the real pages (admin-only cookie token, no-store, noindex, phone/tablet/desktop) → atomic publish (transaction, revision, audit, cache bus) → history with restore; export/import of non-secret settings into the draft.
- Public site now reads the configuration: theme tokens/fonts via CSS variables, header (presets, inverse backgrounds, CTA, social, nested menus with keyboard submenus), dismissible announcement, footer, homepage section registry, listing/article presentation and page size, share links, date format/time zone, favicon/icons, configurable default share image.
- Maintenance mode in the proxy (503 + Retry-After, staff bypass, indexing untouched). Same-origin framing allowed for previews.
- Migration `0007_site_config.sql` (additive). No new dependencies. Old `/admin/settings` redirects.

**Files**: `src/lib/site-config/*`, `src/app/admin/appearance/*`, `src/app/api/admin/appearance/preview/route.ts`, `src/components/{SiteHeader,NavLinks,SiteFooter,Logo,AnnouncementBar,DismissAnnouncement,PreviewBanner,ShareLinks,CopyLink,ArticleList,CoverImage,TopicGrid}.tsx`, `src/components/sections/HomeSections.tsx`, `src/components/site/*`, `src/app/{layout,page,opengraph-image}.tsx`, `src/lib/{settings,dates,media}.ts`, `src/lib/pages/{article,listing,listings}.tsx|ts`, `src/lib/og/card.tsx`, `src/proxy.ts`, `next.config.ts`, `src/app/globals.css`, `src/db/schema.ts`, tests `site-config` (+ `indexing`, `seo-integrations`, `social-auth` adjusted), `docs/APPEARANCE.md`.

**Commands**: see the final report of this change (lint, typecheck, 32 test files, production build, browser flows and width audit).

**Manual steps**: none required; after deploying, review the draft in Admin → Appearance and publish when ready.

## Redesign + social sign-in, profiles and header account menu (2026-10-29, owner request)

**What changed**
- Design system (`docs/DESIGN_SYSTEM.md`): semantic colour tokens with one blue accent and a neutral grey scale, fluid type tokens, reading/page widths, radii, shadows, section rhythm; dark mode now follows the system *and* remembers an explicit choice (header toggle, footer System/Light/Dark) without a flash. Removed gradients, glass, grid backgrounds and the decorative hero mosaic; calmer category/type badges.
- Public pages: new header (accent underline for the current section, search, theme, account control far right; search/theme move into the mobile menu on phones), footer, homepage (text intro, one primary action, featured + recent, compact topics, projects only when published), article page (≈70-character column, TOC in the right margin ≥1280px, labelled code blocks, contained sources/corrections, separated ad slot), listings, static pages, author, search, 404 and a new runtime error page.
- Shared components: buttons/inputs/fields/alerts with sizes and states (16px inputs), pagination, tags, breadcrumbs, cards; ~40 files moved from duplicated light/dark class pairs to tokens.
- Admin: full-height sidebar shell, full-width header, accent current state, table/stat/header primitives, loading skeleton; editor action bar no longer slides under the sticky header; an expired session during save/autosave shows a message instead of navigating away (draft kept locally).
- Auth (`docs/AUTH.md`): Google + GitHub via Better Auth (PKCE, state, OIDC nonce, minimal scopes), buttons only when configured, readable callback errors, safe `next` handling, lowest role for every self-registration, no implicit account linking, explicit link/unlink with fresh-session rule and last-method protection, encrypted provider tokens, `/update-user` disabled.
- Accounts: `/account` (avatar, display name, bio, website, social links; server-validated allowlist) and `/account/settings` (email, sign-in methods, sign out / sign out everywhere); header account menu (keyboard, outside click, Escape, focus return, viewport-safe). Avatars re-encoded to 512px WebP without metadata, stored in R2 under `images/avatars/{user-id}/`, old uploads deleted on replace/remove. App rate limits for profile and avatar changes. `Cache-Control: private, no-store` on account and auth routes.
- Migration `0006_account_profile.sql` (additive, defaults). New direct dependency: `sharp@0.35.5` (already installed as Next's image engine; now declared because avatars use it directly).

**Files**: `src/app/globals.css`, `src/app/{layout,page,error,not-found}.tsx`, `src/app/account/**`, `src/app/login/**`, `src/app/admin/{layout,loading}.tsx`, admin pages (token pass), `src/app/media/avatars/[userId]/[file]/route.ts`, `src/components/{AccountMenu,UserAvatar,HideOnAdmin,SiteHeader,NavLinks,SiteFooter,Logo,Container,PageHeader,ArticleList,TopicGrid,CodeBlock,TableOfContents,Pagination,TagList,Breadcrumbs,AuthorCard,CoverImage,ContentTypeBadge,categoryStyle,icons}.tsx`, `src/components/theme/*`, `src/components/ui/form.tsx`, `src/components/admin/{ui,AdminNav}.tsx`, `src/lib/{auth,auth-providers,auth-errors,avatar,avatar-url,profile,rate-limit,safe-next,session,admin}.ts`, `src/lib/mdx/compile.ts`, `src/lib/pages/*.tsx`, `src/db/schema.ts`, `next.config.ts`, `deploy/base/networkpolicy.yaml` (comment only), `scripts/set-oauth-config.sh`, `.env.example`, `package.json`, tests `social-auth`, `account-helpers`, docs `AUTH.md`, `DESIGN_SYSTEM.md`.

**Commands**: see the final report of this change (lint, typecheck, 31 test files (278 tests), production build, browser checks at 320–1920px light/dark, account-menu keyboard flow, profile form, theme persistence).

**Manual steps**: create the Google and GitHub OAuth clients (`docs/AUTH.md`), `scripts/set-oauth-config.sh mk4`, restart; verify live sign-in and avatar upload with R2.

## Search engines, analytics, AdSense and the block editor (2026-10-29, owner request)

**What changed**
- SEO: SEO/social/noindex fields for posts and pages; image sitemap entries; noindex posts and pages left out of sitemaps; staging crawlable with `X-Robots-Tag: noindex` (was `Disallow: /`, which hides noindex); Google/Bing verification meta from runtime config; IndexNow with a Postgres job queue (retries, dedupe, never blocks publishing); HSTS and Permissions-Policy; `/search` rendered per request.
- GA4 (Consent Mode v2 defaults, manual de-duplicated page views, `article_engaged`, no PII, never on private routes) and AdSense (one tag, labelled reserved slot after articles, test mode outside production, `/ads.txt` verbatim, Google's certified CMP + "Privacy choices" link). Draft privacy and cookies pages bundled for owner review (not auto-published). Details: `docs/SEO_ANALYTICS_ADS.md`.
- Editor: visual block editor over canonical Markdown with protected shortcode blocks and a fidelity check, slash commands, searchable inserter, block move/duplicate/delete, code languages, figures/galleries, safe links; publish/schedule/update/unpublish; server autosave + recovery; optimistic concurrency; revisions with preview/restore; device previews; trash/restore/duplicate; posts and pages dashboards; media search/paging/drag-drop/paste, alt editing and usage warnings; server-side scheduler. Details: `docs/EDITOR.md`.
- Migration `0005_editor_seo.sql`: new columns (defaults keep existing behaviour), `revision` (baseline revision for all existing content), `autosave`, `job`. Additive only; rollback = deploy the previous image (it ignores the new columns/tables), but note it does not know about trash or scheduling: trashed posts would show again and scheduled posts would stay unpublished until rolled forward.
- Security: render-time filter for unsafe URL schemes (`lib/mdx/safe-urls.ts`), save-time link validation.

**Commands**: see the final report (lint, typecheck, 29 test files, build, HTTP checks, browser flows).

**Manual steps**: Search Console/Bing/GA4/AdSense/consent checklist in `docs/SEO_ANALYTICS_ADS.md`; `scripts/set-public-config.sh mk4`; review and publish the bundled privacy/cookies drafts (Admin → Pages); complete "Owner input needed" items.

## Responsive pages, R2 media, Gemini "Generate image" (2026-10-29, owner request)

**What changed**
- Media storage moved from S3 to Cloudflare R2 (S3 API): keys `jithendar/www/media/{type}/{yyyy}/{mm}/{id}.{ext}`; images, video, audio, PDF; presigned direct uploads with server-side verification (size, SHA-256, magic bytes); private files via 5-minute signed links; legacy S3 rows still served until migrated; resumable, verified, non-destructive S3 → R2 migration with dry run, manifest and rollback (Admin → Storage). Details: `docs/MEDIA.md`.
- "Generate image" beside the cover controls: Gemini Interactions API (model from `GEMINI_IMAGE_MODEL`), preview → Use as cover / Regenerate / Discard, alt text required, per-user hourly + concurrency and site-wide daily limits, timeout + cancel, temp storage with 1 h app cleanup and 1-day R2 lifecycle backstop; prompts never stored.
- Responsive: fixed page-level overflow on static pages (sidebar nav) and the contact form (Turnstile compact below 300 px); collapsible admin menu below `lg`; shared accessible dialog (full-screen on phones, focus trap, Escape); tables scroll in their own region; `::video`, `::audio`, `::embed` shortcodes in fixed-ratio frames; cover focal point; footer touch targets; `minmax(0,1fr)` grids.
- Image pipeline bounded: fixed widths/quality, 12 MB source cap, no redirects, 200 MB LRU disk cache; LCP images eager + high priority (Next 16 deprecates `priority`).
- Fixed: server-action uploads were capped at Next's 1 MB default (now 11 MB); local dev without `DATABASE_URL` crashed (PGlite bundled by Turbopack → now external).
- New dependency: `@aws-sdk/s3-request-presigner@3.1157.0` (Cloudflare's documented way to presign R2 URLs; same SDK version as `client-s3`). Gemini uses `fetch` (no SDK).

**Files**: `src/lib/{storage,storage-legacy,media,media-migration,gemini,image-generation,health,db-admin}.ts`, `src/lib/mdx/{shortcodes,tables,compile,html}.ts`, `src/app/media/[id]/[name]/route.ts`, `src/app/api/admin/{images,media-migration}/…`, `src/app/admin/{storage,media}/…`, `src/app/admin/_actions/shared.ts`, `src/components/admin/{Dialog,GenerateImageDialog,CoverImagePicker,MediaPicker,AdminNav}.tsx`, `src/components/{CoverImage,ContentImage,ContentMedia,Mdx,Turnstile,ContactForm,SiteFooter}.tsx`, `src/lib/pages/{article,page-view}.tsx`, `src/app/admin/layout.tsx`, `src/app/globals.css`, `src/db/{schema.ts,migrations/0004_r2_media.sql}`, `next.config.ts`, `deploy/base/{deployment,networkpolicy}.yaml`, `deploy/r2/{cors,lifecycle}.json`, `scripts/set-media-config.sh`, `.env.example`, `docs/{MEDIA,DEPLOYMENT}.md`, tests `media-storage`, `r2-config`, `image-generation`, `media-migration`, `responsive-content`.

**Commands**: see the final report of this change (lint, typecheck, tests, build, browser audit at 320–1920 px).

**Manual steps**: create the R2 bucket, token, CORS and lifecycle rules; `scripts/set-media-config.sh mk4`; choose `GEMINI_IMAGE_MODEL`; deploy; migrate legacy media if any (`docs/MEDIA.md`). Update the privacy policy to mention Gemini (editor-only) and YouTube/Vimeo embeds if used.

## CI deploys with kubectl, Argo CD removed (2026-10-27, owner request)

- **Why the live site did not change:** the owner ran `kubectl apply -k` from a checkout one commit behind `origin/master`. The local overlay pinned the old image (`dcdd3d7`), and CI had already pinned the new one (`d54da88`, `sha256:430f…`). The CI `deploy` job for that run was also waiting for an Argo CD app that had been deleted.
- **New deploy job:** loads `JITHENDAR_KUBECONFIG` (environment `production`), pins the digest built in the same run, then server dry-runs and applies `deploy/production`. It waits for `rollout status` (`rollout undo` on failure), waits for `/api/health` to report the commit, and runs the smoke test. The credential file is removed in an `always()` step.
- **CI identity:** `deploy/ci-access/rbac.yaml` (ServiceAccount, Role, RoleBinding; namespace `jithendar`; get/list/watch/create/update/patch on only the kinds in the overlay; read-only pods, events, replicasets; no delete; no Secrets). `scripts/ci-kubeconfig.sh` mints a 1-year token, refuses over-privileged or non-working credentials, and stores the GitHub secret.
- **Argo CD:** removed `argocd/jithendar-com.yaml` and its catalog entry, reverted the auto-sync exception in `scripts/argocd/validate.py`, updated `argocd/README.md`, and set `tests/test_argocd_catalog.py` to 25 apps. That test was already failing on `master` (26 expected, 25 present) after jithendar-com was commented out. During this change, a first edit accidentally commented out `jaeger.yaml`; caught by the validator count and fixed before reporting.
- **Checks:** actionlint, shellcheck, `validate.py` (25 apps, 79 resources), catalog tests 11 passed, RBAC server dry run passed.
- **Not done (blocked by the agent permission policy, owner to run):** `kubectl apply -f deploy/ci-access/rbac.yaml` and `scripts/ci-kubeconfig.sh mk4`. Until then the `deploy` job fails at "Load cluster credentials" with a clear message.

## Phases 3 + 4 — Transparency pages and content platform (2026-10-27, owner request: "implement complete website")

**Status:** complete locally. Not yet pushed; CI deploys on push. Phase 5 (n8n/OpenAI) and Phase 8 (monetisation scaffolding, observability) are not website features and were not started. Phase 7 (WordPress migration) is unnecessary; see AUD-008.

**Phase 3, transparency**
- `content/pages/`: about, contact, editorial-policy, corrections-policy, ai-use-policy, privacy-policy, terms. Rendered by `src/app/[page]`, editable as MDX, with `updatedAt` shown.
- Policies describe only the workflow that exists in this repo. Unverifiable facts (bio, contact email, legal entity, jurisdiction, log retention, licences, sponsorship rules, AI providers) are `<Todo>` blocks: visible in dev/preview, **render nothing in production**.
- Author profile: verified GitHub link (`github.com/mrjithendar`, name matches), bio TODO. "Open-source" wording avoided because the RoboShop AI repo has no licence.
- Article page: distinct badges for News / Analysis / Tutorial / Opinion / Curated summary / Project / Sponsored; byline → author page; published, updated, reading time; category link; sources; corrections log (links to the policy); curated and sponsored disclosures; tags.
- `docs/GOOGLE_NEWS_READINESS.md`.

**Phase 4, platform features**
- Category (`/category/<c>`), tag (`/tag/<t>`), collection and author listings with `/page/<n>` pagination (`/page/1` → 308 to base, out of range → 404). Taxonomy pages with < 3 items or no intro are `noindex, follow` and kept out of the sitemap; tag pages are always noindex. Category intros live in `src/config/taxonomy.ts`.
- Related reading: explicit `related` frontmatter first, then category (3) / related-category pair (1) / shared tag (2) scoring, deterministic tie-break, published only.
- Reading time; "On this page" TOC from h2/h3 (ids by rehype-slug, collected in the same compile); Shiki highlighting at render time (light/dark); copy button with an `aria-live` announcement.
- Search: `/search-index.json` (published only), lazy-loaded client search at `/search` (noindex).
- RSS 2.0: `/feed.xml` and `/category/<c>/feed.xml`, autodiscovery link in `<head>`.
- Broken-internal-link check (`src/lib/content/links.ts`), run by `npm test` against real content, so CI fails on a broken link.
- `npm run preview` (`CONTENT_PREVIEW=true`) shows `review` items locally with a badge; forced off when `APP_ENV=production` (tested).
- Site icon; redesigned header, footer (topics, policies, RSS) and homepage (news, articles, projects, topics, empty state).
- Two drafts for owner review, `status: review` (not public): `projects/roboshop-ai` (facts from the repo README only) and `blog/deploy-nextjs-kubernetes-argo-cd` (from this repo's real manifests and workflow).

**New dependencies:** `shiki` + `@shikijs/rehype` (build-time highlighting, no client JS), `rehype-slug` (heading ids), `hast-util-to-string` + `unist-util-visit` (TOC plugin; already transitive deps of MDX), `@types/hast`.

**Fixed along the way:** inline code was dark-on-dark in dark mode (typography plugin `lab()` fallback), now an explicit pill style; `/favicon.ico` 404 console error, now fixed with an icon; a `setState`-in-effect lint error in search, removed by dropping the `?q=` prefill.

**Commands run → result** (Node 26.8.2)
| Command | Result |
|---|---|
| `npm run lint` | Pass. 0 problems |
| `npm run typecheck` | Pass |
| `npm test` | Pass. 11 files, 88 tests |
| `APP_ENV=production npm run build` | Pass. No warnings |
| `kubectl kustomize deploy/production` | Pass |
| `shellcheck scripts/*.sh` | Pass |
| Production server + curl, fixture content | Pass. Status, single `<h1>`, canonical and robots correct on 19 routes; feeds valid; search index and sitemap published-only |
| Production server + curl, real content | Pass. 7 pages 200 and indexable; 0 `TODO(owner)` in HTML; review drafts 404 |
| Lighthouse 12.8.2, local `http://` | Home mobile 96/100/79/100 (perf/a11y/bp/seo), desktop 100/100/–/100; about mobile 96/100; blog 96–100 perf, a11y 100 (SEO 66 because the empty listing is noindex by design); article (staging preview) mobile 95, desktop 100, a11y 100 (SEO 66 because staging is noindex). Best-practices deductions are only HTTPS/HTTP2 audits from serving locally over http. Mobile LCP 2.7–2.9 s includes ~1.1 s of a local HTTPS-upgrade fallback; on HTTPS it would be about 1.6–1.8 s (estimate, not measured). These are lab scores, not field data |

**Open:** owner TODOs (see `GOOGLE_NEWS_READINESS.md`); AUD-018 (client-rendered 404 body on dynamic routes); no published content yet.

## Deployment to mk4 over HTTPS (2026-10-27, owner request; ahead of the Phase 6 plan)

**Status:** manifests, Dockerfile, CI and Argo app written and validated; ECR repo created. **Waiting on the owner to commit and push.**

**Update (owner request: "CI should build and deploy"):** CI now deploys end to end without cluster credentials. `publish` commits the image digest to `deploy/production`, Argo CD auto-syncs `jithendar-com` (no prune, no self-heal; allow-listed exception in `scripts/argocd/validate.py`), and `deploy` waits for `/api/health` to report the commit, then runs `scripts/smoke.sh`. This replaces the earlier one-off `kubectl apply` plan; the only manual cluster step is creating the Argo Application once. Checks: actionlint + shellcheck clean; `validate.py` 26 apps OK; catalog tests 11 passed; Argo app and digest-pinned overlay pass server dry run; site tests 67 passed.

**Changes**
- `src/app/api/health/route.ts` + test: probe endpoint.
- `Dockerfile`, `.dockerignore`: multi-stage, `node:26-alpine`, non-root UID 1000, standalone output.
- `deploy/base/*`, `deploy/production/*`: see `docs/DEPLOYMENT.md`.
- Outside the site folder (shared files): `argocd/jithendar-com.yaml`, an entry in `argocd/kustomization.yaml`, `.github/workflows/ci-jithendar-com.yml`.
- AWS: created ECR repository `jithendar-com` (immutable tags, scan on push, lifecycle keeps 30).

**Commands run → result**
| Command | Result |
|---|---|
| Read-only `kubectl get` on mk4 | Nodes arm64 ×4; `letsencrypt-prod` Ready; `/` unclaimed on jithendar.com; **Certificate `jithendar-com` missing** (AUD-003) |
| `kubectl kustomize deploy/production \| kubectl apply --dry-run=server` | Pass. All 11 objects accepted (incl. cert-manager and Traefik CRDs); nothing persisted |
| `python scripts/argocd/validate.py` | Pass. 26 Applications, 90 unique resources, no overlapping ownership |
| `pytest tests/test_argocd_catalog.py` | Pass. 11 tests |
| `npm run lint` / `typecheck` / `test` / `build` | Pass / pass / 66 tests pass / pass |
| `docker build` | **Not run.** No local Docker engine; owner chose GitHub Actions |
| Workflow run | **Not run.** Needs a push |

**Open**
- Whether the self-hosted runner's AWS identity can push to the new repository is unverified (it pushes `roboshop-*` today).
- `node:26-alpine` is pinned by tag, not digest (same as the RoboShop images).
- WordPress leftovers in `jithendar`: PVCs `wordpress-mysql` and `wordpress-wordpress`, and Secret `wordpress-credentials`. Untouched; delete only with owner approval.

## Phase 2 — Content model & SEO foundation (2026-10-27)

**Status:** complete. Not deployed (Phase 6). jithendar.com still returns 503.

**What changed**
- Scaffolded Next.js 16.4.3 (App Router, React 19.3, TS 5.9, Tailwind 4) with `output: "standalone"`. It has its own `package.json`, separate from the RoboShop root.
- Zod content schema, a loader that reports every error at once, and `getPublishedContent()` as the single read path. Collection ↔ contentType rules.
- Routes: `/`, `/blog`, `/news`, `/projects`, `/<collection>/<slug>`, `/authors/<slug>`, `/sitemap.xml`, `/news-sitemap.xml`, `/robots.txt`.
- Metadata: `%s | Jithendar.com` titles, per-page absolute canonicals (none at root level), Open Graph and Twitter cards, one `<h1>` per page (MDX `#` demoted to `<h2>`).
- Non-production: `noindex, nofollow` meta tag (build time, `APP_ENV`), `X-Robots-Tag` header and disallow-all `robots.txt` (request time, `APP_ENV` + host).
- JSON-LD builders (Person, Organization, WebSite, ProfilePage, NewsArticle/BlogPosting/CreativeWork, BreadcrumbList) with `<` escaping.
- `src/config/redirects.ts` (empty, one-hop tested) and `src/config/gone.ts`: 410 for the 21 hijacked WordPress URLs (AUD-002). The proxy does its own trailing-slash 308, so gone URLs answer 410 in one hop.
- Baseline headers: `nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY`; `X-Powered-By` removed.

**New dependencies (justification)**
- `@mdx-js/mdx`: official MDX compiler, chosen over the less-maintained `next-mdx-remote`.
- `yaml`: frontmatter parser using the YAML 1.2 core schema, so timestamps stay strings with their offset. `gray-matter`/js-yaml would turn them into `Date` objects and lose the offset.
- `zod`: schema validation (required by the spec).
- Dev: `vitest` (TypeScript/TSX tests; the root's `node --test` would need extra tooling); `fast-xml-parser` (XML validity assertions); `@tailwindcss/typography` (article prose); `eslint-config-next`.
- `eslint` stays on 9.x (npm marks it deprecated). The plugins bundled with `eslint-config-next` 16.4.3 only accept ESLint ≤ 9. Revisit when they support 10.
- `typescript` 5.9.3 rather than the root's 7.0.2: `typescript-eslint` supports TS < 6.1 only.

**Files touched** (all under `sites/jithendar-com/`)
- Config: `package.json`, `package-lock.json`, `.nvmrc`, `.gitignore`, `.env.example`, `next.config.ts`, `tsconfig.json`, `postcss.config.mjs`, `eslint.config.mjs`, `vitest.config.ts`
- `src/config/{site,taxonomy,redirects,gone}.ts`, `src/proxy.ts`
- `src/lib/content/{schema,frontmatter,load,index}.ts`, `src/lib/seo/{canonical,jsonld,news-sitemap,sitemap,robots,xml}.ts`, `src/lib/dates.ts`, `src/lib/pages/{collection,article}.tsx`
- `src/components/{JsonLd,SiteHeader,SiteFooter,Mdx,ArticleList,Breadcrumbs}.tsx`
- `src/app/**` (layout, home, not-found, 3 collections × 2 routes, author, sitemap, news-sitemap, robots)
- `content/authors/jithendar-dharmapuri.mdx` (name only, `TODO(owner)` for the rest); empty `content/{blog,news,projects}/`
- `tests/*.test.ts` (8 files, 65 tests), `tests/fixtures/content/**` (9 articles covering every status and edge case)
- Docs: `README.md`, `docs/CONTENT_MODEL.md`; updated `AGENTS.md`, `docs/SEO_AUDIT.md`, `docs/IMPLEMENTATION_PLAN.md`

**Commands run → result** (Node 26.8.2)
| Command | Result |
|---|---|
| `npm install` | Pass. 505 packages. `unrs-resolver` postinstall not run (npm allowScripts); lint works without it |
| `npm run lint` | Pass. 0 problems |
| `npm run typecheck` (`next typegen && tsc --noEmit`) | Pass |
| `npm test` (vitest) | Pass. 8 files, 65 tests |
| `APP_ENV=production npm run build` | Pass. No warnings; standalone output holds `server.js`, `node_modules`, `content` only |
| Standalone server + curl, **fixture content** | Pass. Published article 200; draft/review/archived/future/wrong-collection 404; external canonical respected; single `<h1>`; JSON-LD dates match the page; sitemap excludes non-indexable URLs; news sitemap 48 h window (by real clock); 410s; 308 slash redirect relative, one hop; staging host → `X-Robots-Tag` + disallow-all robots |
| Standalone server + curl, **real content** | Pass. `/` 200 indexable; empty listings and author page `noindex, follow`; sitemap = homepage only; news sitemap valid and empty; CSS served; no server errors |
| Lighthouse | **Not run.** Phase 4 |
| Root `npm test` (RoboShop) | **Not run.** No RoboShop files changed |

**Note on the server check:** one intermediate run was answered by a stale server still bound to the port (`EADDRINUSE`). That run was discarded; results above come from fresh servers on the final builds.

**Open issues**
- Author bio, `jobTitle`, `sameAs` and the publication name: `TODO(owner)` (Phase 3).
- There is no published content yet, so the live site would be a homepage only. That's intentional: no fabricated posts.
- AUD-003 (shared TLS certificate) still unverified on the cluster.
- `www` → apex redirect must be recreated at ingress (Phase 6).

**Manual steps required (owner)**
1. Use Node 26: `export PATH=/opt/homebrew/bin:$PATH` (or reorder `PATH` in `~/.zshrc`).
2. Consider excluding `sites/jithendar-com/node_modules` and `.next` from Google Drive sync (AUD-016).
3. Phase 1 owner items 1, 2, 4 and 5 below are still open.

## Phase 1 — Audit & plan (2026-10-27)

**Status:** complete. Awaiting owner actions in IMPLEMENTATION_PLAN.md Phase 1.5.

**What changed**
- Stopped at first inspection: no Next.js repo existed, and the live site was a hijacked self-hosted WordPress. The owner removed WordPress (`argocd/wordpress.yaml` deleted, `argocd/kustomization.yaml` updated, both uncommitted) and confirmed its data is not needed.
- Created the site folder with standing rules and the audit/plan docs. No application code.

**Files touched**
- `sites/jithendar-com/AGENTS.md` — standing context and rules, adapted to verified state
- `sites/jithendar-com/docs/SEO_AUDIT.md` — findings AUD-001 to AUD-017
- `sites/jithendar-com/docs/IMPLEMENTATION_PLAN.md` — decisions D-1 to D-6, rescoped phases, risks
- `sites/jithendar-com/docs/PROGRESS.md` — this log

**Commands run → result**
| Command | Result |
|---|---|
| `curl` against public jithendar.com URLs (`/`, robots, sitemaps, feed, WP REST listings) | Ran. Evidence recorded in SEO_AUDIT.md |
| `openssl s_client` against jithendar.com:443 | Ran. Let's Encrypt cert for apex + www, valid until 2027-01-25 |
| `lint`, `typecheck`, `test`, `build` | **Not run.** No site code exists yet (Phase 2 scaffolds it) |
| Root `npm test` (RoboShop) | **Not run.** Out of scope; this phase changed no RoboShop code |
| `kubectl` against the cluster | **Not run.** AGENTS.md A3.3: agents do not touch the live cluster |

**Open issues:** AUD-002, AUD-003, AUD-004, AUD-005, AUD-007, AUD-010 to AUD-016.

**Manual steps required (owner)**
1. Check the shared TLS Certificate/Secret in namespace `jithendar` (AUD-003).
2. Check the workloads the hijacked pod could reach and rotate the credentials it could see (AUD-001).
3. Install Node ≥ 24 locally (AUD-015).
4. Confirm the publication name and host provider/spec (AUD-009).
5. Say whether an older WordPress.com export with real posts exists (AUD-008).
