# Editorial automation (D-148)

What happens to an editorial calendar item after a topic reaches the calendar, and what the admin controls. Code:
`src/lib/editorial/` (policy, settings, pipeline, publishing, slots, zoned). Settings: Settings → Editorial calendar →
Publishing and scheduling.

## Pipeline states

| State | Set by | Next |
|---|---|---|
| `topic_selected` | topic selection (later PR) | `calendar_created` |
| `calendar_created` | `createItemWithMeta`; the column's default | writing starts (Generate, a date, the preparation lead, news at once) |
| `article_research` | `runEditorialCrew` before kickoff; agent `POST /drafts/{id}/status generating` | `article_drafted` or `generation_failed` |
| `article_drafted` | `handOffToCms` (draft written into the post, cover job started) | tick: `images_generated` / `image_generation_failed` |
| `images_generated` | tick: post has a cover and no image job is running | tick: `content_validated` / `validation_failed`; with the quality gate on (D-180), a check run, then `ready_for_review` / `validation_failed` |
| `ready_for_review` | quality gate on: every mandatory check passed on the post as it is now | a person's Approve: `content_validated`; an edit: `images_generated` (checked again) |
| `content_validated` | tick: `publishIssues` empty, no fact-check errors, cover present; with the gate on, a person's approval | policy (gate on: an item never approved, or edited after approval, goes back to `images_generated`) |
| `scheduled` | tick under `auto`, or a person's Schedule | publish tick: `published` |
| `published` | publish tick (`calendarPublished`), or `syncPublished` for posts published in the editor | end |
| `research_failed` | research gate (later PR) | person |
| `generation_failed` | kickoff refused; agent reports generation_failed | Generate again |
| `image_generation_failed` | the cover job failed or kept nothing | a cover set in the editor moves it on |
| `validation_failed` | the checks failed (again checked after the post is saved), or the re-check at publish time | person fixes the post |
| `publish_failed` | 5 failed publish attempts (post back to draft) | person |
| `cancelled` | Delete | end |

Every change is a row in `seo_calendar_events` (state, from_state, note, actor, detail, at). Automatic changes are made
as `editorial-automation`; posts are edited as the item's owner or the post's author when staff, else the first admin.

### The stored status follows the state (D-188)

The row's older `status` column (suggested, approved, drafting, in_review, published, dropped; filters and history read
it, the calendar shows the phase) never contradicts `pipeline_state`. `lib/editorial/calendar-status.ts` holds the one
table; `moveTo()` applies it on every move (and on a move to the same state), `reconcileCalendar()` on the worker's tick
(every 30 seconds; since KAN-170, D-398, reading the calendar no longer reconciles). Only a contradiction changes the status:

| Pipeline state | Status it rules out | Becomes |
|---|---|---|
| `article_research` | suggested, approved, in_review | drafting |
| `research_failed`, `generation_failed` | drafting | approved (an Improve run that failed on a written draft stays in_review) |
| `article_drafted`, `images_generated`, `image_generation_failed`, `ready_for_review`, `content_validated`, `scheduled`, `publish_failed` | suggested, approved, drafting | in_review |
| `validation_failed` | suggested, approved, in_review | drafting |

`topic_selected`, `calendar_created`, `published` and `cancelled` leave the status alone; `published` and `dropped` are
never changed (the post and Delete own them); drafting / in_review are only set on an item that has a post. Migration
0085 applied the table once to the rows written before.

A source without a publisher is valid (D-188): a post's `sources[].publisher` may be empty or missing, and the article
shows the title alone. Before, such a draft stopped at `validation_failed` with `sources.0.publisher: Too small`.

## Publishing policy

| Policy | After `content_validated` |
|---|---|
| not chosen (default) | nothing: "No publishing policy is chosen yet" |
| `drafts` | nothing: a person schedules |
| `approval` | an undated item gets a proposed date and time (the earliest free slot); a person presses Schedule |
| `auto` | an item with a planned date, or time-sensitive news, is scheduled in the earliest free slot from its planned time (never sooner than 2 minutes); an undated evergreen item waits for a date |

Time-sensitive means `brief.intent = news`, `brief.collection = news`, or source news / X. Under `auto`, when such an
item's earliest slot is taken, the earliest evergreen item the automation scheduled in the way is moved to its next
free slot (same time of day), or unscheduled when there is none. Items a person scheduled are never moved.

`schedule_origin`: null (automation may schedule), `automation`, `person`. A person's Schedule, a date picked by a person, or
Unschedule set `person`; the automation then only notes "press Schedule".

## Limits and slots

`limits.perDay`, `limits.perWeek` (Monday to Sunday), `limits.minGapMinutes`, `times` (HH:MM list). All empty by default
(no limit, any time), in the site's time zone (site.json `timeZone`). Every scheduled and published post counts,
people's included; a person's own Schedule is never refused. Slots are searched 90 days ahead (`SLOT_HORIZON_DAYS`).
`findSlot` in `slots.ts` is pure and tested.

## Publishing

`publishDuePosts` (every 30 s) handles each due post on its own. A calendar post goes through `publishDue`
(`lib/editorial/publication.ts`, D-181, "Publication and lifecycle" below): eligibility is checked; a post that only
waits (not approved, approval out of date, paused, backoff) stays scheduled with the reason as its note; one that fails
a check goes back to draft, `validation_failed`, audit `seo.calendar.publish_held`; one that must not go out (already
published, cancelled) goes back to draft, audit `seo.calendar.publish_refused`. An eligible post gets a publication
attempt and publish_flow publishes it; the item becomes `published` at once (`calendarPublished`). Other posts are
published by the scheduler as before.

A publishing error is retried after 1, 2, 4 and 8 minutes; the fifth failure puts the post back to draft
(`publish_failed`, audit `seo.calendar.publish_failed`); Retry publishing (a person) schedules it again.

## Publication and lifecycle (D-181)

**Eligibility** (`lib/editorial/eligibility.ts publicationEligibility`). A calendar post is published only when all
seven hold; each failure is a reason in words with its requirement and kind (wait, hold, refuse):

| # | Requirement | Not met |
|---|---|---|
| 1 | The topic is validated: its candidate's `validation_status` is valid (D-178), or a person marked it validated with a reason. Every item, news and person-added included | wait |
| 2 | The article exists and is complete (not being written, not the generated outline, no image job running) | wait / hold |
| 3 | The quality checks pass (`publishIssues`, cover, no fact-check error; with Quality review on, `qualityGate` passed on this version, image checks excepted) | hold / wait |
| 4 | The required visual audits pass (`visualAuditGate`: the image checks passed on this version) | hold / wait |
| 5 | A person's approval of the post exactly as it is (setting **Require a person's approval to publish**, `requireApproval`, on by default) | wait |
| 6 | The schedule is confirmed (the post is scheduled), its time has come, automatic publishing is not paused for an automation-scheduled post, no backoff | refuse / wait |
| 7 | No publication exists or is in progress, the item and its publication are not cancelled | refuse / wait |

The same check runs when a person schedules or publishes a calendar post (`posts.ts updatePost` → `calendarPublishGate`,
schedule and publish-now modes: the person's own save is the approval), when the automation would schedule
(`actOnPolicy`, "Ready, not scheduled yet: …"), at the publish tick, at the claim and at the publish.

**Approval.** `seo_editorial_calendar.approved_by/_label/_at/approval_source/approval_note/approved_content_hash`.
Sources: `approve` (Approve for publication), `schedule` (a person's Schedule or Retry), `review` (Approve & publish in
the review queue), `editor` (Publish in the editor), `quality` (an admin's Approve in the quality review, D-180). One
approval for both reviews: Approve for publication on an item waiting in the quality review (`ready_for_review`) runs
`approveQuality` first and is refused with the failures unless every mandatory check passed on this version. The approval is bound to `editorial_content_hash(post)` (what
readers and search engines see: title, slug, description, body, category, tags, images, sources, SEO and social fields,
canonical URL, noindex, members-only, JSON-LD, sponsorship); any change makes it stale. It counts only while the
approver is still an admin. Only an admin signed in as themselves can approve (`canApprove`: role admin, an email
label, not the automation); the automation, flows, the SEO agent and API keys cannot. A save by someone else (an API
key) may schedule an approved post but not change it in the same save (checked inside the transaction).

**Publication attempts** (`seo_publications`). One row per attempt: trigger (schedule, retry, review, editor), who
asked, executor (`flow` = publish_flow, `web` = the web app), status pending → claimed → published, or failed /
cancelled with `error_type` (publish, lost, ineligible, duplicate, cancelled), its eligibility at the time, the public
URL and post version, the live check. Unique indexes allow one attempt in progress per item and one published row per
post, so two replicas, a retried request or a second flow can never publish twice. A published row whose post was
later unpublished in the editor is marked `error_type = unpublished` (D-295): it stays as history, no longer counts as
"already published" or holds that index, and its live check stops.

- **Dispatch.** The tick records a pending attempt (10-minute lease) and starts publish_flow
  (`POST /editorial/publications/{id}/start`, trigger `publication`). Calendar mode: claim (eligibility again, pending →
  claimed, 5-minute lease), publish (eligibility again; the post, its revision, its audit entry and the attempt in one
  transaction; a repeat replays the result), verify. docs/seo/FLOWS.md "publish_flow".
- **Without the agent** (legacy, the start fails, or the previous attempt was lost) the web app claims and publishes
  the attempt itself; its live check runs in the editorial tick's sweep (40 s, 30 s, 60 s).
- **Recovery** (`publicationSweep`, editorial tick): pending past its lease → failed/lost (the next one runs in the web
  app); claimed past its lease → failed (backoff) or, if the post went live another way, cancelled/duplicate.
- **Live check**: HTTP 200, the canonical URL (the post's own override when set), indexable in production, the title,
  the meta description (the post's SEO description when set) and og:title, valid JSON-LD and its structured data. A
  final failure audits `seo.calendar.publication_verification_failed` and alerts the admins; the post stays published.

**Lifecycle.** Five independent fields on `seo_editorial_calendar`, derived from what happened (`lifecycle.ts
deriveLifecycle`) and synced after each step and in the editorial tick; every change goes to `seo_lifecycle_events`
with who or what made it and why (`detail.outOfOrder` and the metric `moks_editorial_lifecycle_out_of_order_total` when
a change skipped the allowed transitions, e.g. after a manual database fix):

- topic: new, validated, scheduled (has a calendar date), in_progress, completed, cancelled;
- validation: new, processing, valid, invalid, held, failed;
- draft: not_started, researching, drafting, generating_assets, validating, needs_attention, ready_for_review, approved,
  rejected, cancelled;
- asset: pending, generating, generated, auditing, verified, needs_attention, failed;
- publication: not_scheduled, planned, awaiting_approval, approved, scheduled, publishing, published, failed, cancelled.

**Unpublished in the post editor** (D-295, KAN-128). A save that takes a published calendar post off the site (to
draft or review) sends its item back to Validated, as Cancel publication does: `pipeline_state` `content_validated`
with the note "Unpublished by X in the post editor. Approve or schedule it again to publish it", status in review,
`published_at` cleared, the publication cancelled (topic in progress, publication cancelled; the only moves out of
completed and published). Results and the outcome metrics count only items whose post is published, so it leaves them
until it is published again; its `seo_topic_outcomes` row stays.

The topic's calendar date (`target_date`) and the post's publication time are separate: topic `scheduled` is the
calendar's plan; publication `scheduled` is a confirmed publication. `pipeline_state` stays the automation's step.

**People's actions** (Pipeline → Publication, `POST /api/admin/editorial/items/{id}/publication`, admins as
themselves; a transition the table does not allow is 409 in words): approve; reject (reason required: unschedules,
withdraws the approval, `validation_failed`; an edit reopens the draft); mark topic validated (reason required);
retry (a failed publication, or skip the wait after a failed attempt); cancel (before publishing starts: pending
attempts cancelled, the post back to draft, the calendar date kept; refused while claimed); check live page.

**Metrics** `moks_editorial_publications_total{outcome}`: published, waiting, held, ineligible, duplicate,
failed, lost, cancelled, retrying, verified, verification_failed. `moks_editorial_publication_refused_total{path,
reason}` (D-383): approvals and publications refused on the approve, quality, save, request, tick and draft paths, by
reason (critical_blocker, approval_stale, an eligibility reason…); waits are not counted.

**One approval (D-383).** Calendar's Approve and the quality review's Approve are the same function: both refuse a
published or publishing item, a draft that is not ready, failed quality checks and a critical blocker (read the same
way as every publish path reads it), and the approval, its publishing record and its audit entry commit together.

**Reliability guarantees (D-340).**

- The approval, the eligibility check and the publish happen in one transaction over the locked calendar row, in the
  web app's save and in the flow's publish; a change or cancel that commits first makes the publish refuse
  (`approval_stale`, `withdrawn`). An approval counts only while its approver is an admin who is not banned.
- The flow sends its run id with claim and publish: a claim repeated by the same run inside its lease is answered
  again; any other run is refused.
- What follows a publication (item, caches, search engines, moks-rag, announcement) is recorded on the attempt
  (`after_publish_at`, or `after_publish_error` with tries). A replayed publish or the tick's sweep finishes it when a
  run died in between (five tries).
- Automated pipeline moves never move a `published` or `cancelled` item (`OPEN_STATES`).

## Publish requests, readiness and stuck items (D-192)

**A wait is not a failure.** A person's Publish, Publish now, Schedule or Approve & publish (single or bulk) whose only
unmet reasons are self-clearing waits (`images_pending`, `quality_pending`, `visual_audit_pending`,
`article_incomplete` (not for a person's request, D-354), `not_due`; `eligibility.ts onlySelfClearing`) records a publish request on the item
(`publish_request_by/_by_label/_at/_mode/_publish_at/_source/_note`, audit `seo.calendar.publish_requested`) and
answers "Will publish when …" (`queuedMessage`). `publishRequestsTick` (editorial tick, before `publicationSweep`) runs
`publicationEligibility` in the requested mode with the person as approver: eligible → `publishPost` in their name;
still waiting → note updated; hold, refusal, approver no longer an admin, or a publish error → withdrawn with the reason
(`seo_calendar_events`, lifecycle). Holds and refusals fail at once, as before. Withdraw request
(`POST …/publication {action:"withdraw"}`), Cancel and Reject clear it. Bulk summaries: "X done, Y queued (waiting),
Z failed." (`lib/bulk-summary.ts`).

**Bound to the text (D-354).** A request stores `publish_request_text_hash = editorial_text_hash(post)` (the content
hash without the cover, the social image and inline image lines). The tick withdraws it when the text changed, and
`calendarPublishGate.check` compares it again with the calendar row locked (409 `request_text_changed`). A request is
not queued while `article_incomplete` is among the reasons (no text to approve yet). Requests stored before migration
0104 without a hash keep the earlier behaviour.

## Publishing governance (D-354)

- **Git pushes.** `brief.git_publish_rights` is set on every push (`git-import.ts recordPushRights`): true only for an
  admin with `posts:write` (`governance.ts pushHasPublishRights`). Only then does a Git item skip the approval
  (`gitSelfApproved`, `GIT_SELF_APPROVED_SQL`, used by requirement 5, both publishing transactions and the pipeline).
- **Append-only audit** `seo_publication_audit`: approved (same statement as the approval), published (inside the
  publishing transaction), approval_cleared, publish_requested, publish_request_withdrawn, publication_cancelled,
  publish_refused, verified, verification_failed, follow_up_done (once per attempt), follow_up_failed, unpublished; each
  with post version and content hash. A trigger refuses UPDATE, DELETE and TRUNCATE. `publicationAuditOf` pages it.
- **Governance status** `governanceStatus()`: Draft, Awaiting review, Changes requested, Approved, Scheduled,
  Publishing, Published, Failed, Withdrawn, Archived, derived from the lifecycle; returned with the newest records by
  `GET /api/admin/editorial/items/{id}/publication` (`?audit=1&before=&limit=` for older records).

**Readiness checklist** (`readinessChecklist`, `GET /api/admin/editorial/readiness?id|postId&mode`): the seven
requirements as OK / Waiting / Blocked with reasons, in the editor, the review queue and Pipeline → Publication.
Publish is disabled only when one is blocked.

**Stuck image jobs** (`MEDIA_JOB_STALL_TIMEOUT_MS`, Generation limits, 5–1,440 minutes, empty = off): an image or
infographic job with no heartbeat (or update) for that long is restarted once, then failed with `error_code` "stalled";
the draft image and `asset_state` follow. Off: the 10-minute silent-runner restart (up to 3) as before.

**Stuck items** (`editorial_stuck_alerts`: `afterHours` 1–720, empty = off; `email` off): a banner on the calendar and
the pipeline and a count in the overview for items at a failed step, waiting in a step, with a publish request, or due
and not published for longer than that; with email on, each is sent once (`editorial_stuck_alerts_sent`).
`failedEmail` (on by default, Phase 02, G-OBS-3): one email as soon as items enter a failed step, with the reason
and a link, to the same recipients, without the threshold; each failure once (`editorial_failed_alerts_sent`). The
first round after deployment only records the time, so earlier failures are not emailed.

**Research failures by cause** (overview, 7 days, `seo_calendar_events`): too few sources / cut off at the output limit
/ other.

**Migration 0086** also re-checked once: publisher-only `validation_failed` → `images_generated`; researcher-truncated
`research_failed` / `generation_failed` (dated, no written post) → `calendar_created`. Roll back with
`src/db/rollback/0086_publish_requests.down.sql` (drops the columns).

## Preparation lead

`preparation.leadHours` (empty by default): a dated item starts writing that many hours before its publication time
(the editorial tick starts it, at most 20 items per tick); empty = as soon as it has a date. News is always written at
once. Without the SEO agent (legacy mode) nothing is started.

## Emergency pause

Settings, or Pause / Resume on the calendar (`POST /api/admin/editorial/pause`, admins, audit `editorial.pause`
(warning) / `editorial.resume` (notice), written in the same transaction as the change, D-383). Records who and when.

**While paused, also stop writing and images** (`pauseStopsWork`, off by default, D-184). Pause alone stops automatic
scheduling and publishing; with this on, the work that spends model budget stops too:
- no draft starts on its own: preparation time (the tick), a date picked for an item, news topics, content ideas. The
  item is put on the calendar with the note "Writing waits …" and `brief.writingDeferred`; a news topic is recorded by
  its flow as scheduled (no run);
- no image job starts: not the automatic cover when a draft that was already being written is handed off, and not the
  tick's image step. A drafted item without its cover stays `article_drafted` with the note "Images wait …"; one whose
  cover is there (a person added it) still moves on, and finished images are still placed. A draft written from
  research (D-179) gets no images planned or started either: the images flow ends `images_held` and the tick plans
  them after Resume.

After Resume the tick writes every held-back item at once (whatever the preparation lead) and requests the covers that
waited. Generate draft and the other buttons a person presses are never held back.

## Operations

- Is the tick running? `log` lines `operation=editorial_tick` and `operation=editorial_state`; items stuck in
  `article_drafted` with "Waiting for N image jobs" point at the image jobs (Media → Generate, AI & SEO → Runs).
- Why was a post not published? Pipeline → Publication (the requirements not met, the attempts, the lifecycle history),
  the item's note and `seo_calendar_events`; audit actions `seo.calendar.publish_held`, `seo.calendar.publish_refused`,
  `seo.calendar.publish_failed`, `seo.calendar.publication_verification_failed`.
- An attempt stuck in publishing: it is recovered within 10 minutes (pending) or 5 (claimed) by the editorial tick;
  `select status, error_type, error, lease_until from seo_publications where calendar_id = …`.
- Roll back: pause first (the pre-D-148 code schedules every dated item by itself), then the app, then
  `src/db/rollback/0068_editorial_automation.down.sql`.
- Roll back D-181: stop the SEO agent, then the app, then `src/db/rollback/0078_publication_lifecycle.down.sql` (the
  approvals, attempts and lifecycle history go; `seo_calendar_events` stays).

### Editorial inventory: where history and the calendar disagree (KAN-170, D-398)

A read-only report of historical content that the calendar, posts, drafts and runs disagree about, each kind with
its count, the ids, who resolves it and a dry-run fix. Nothing is changed by the report, and nothing in its plan is
applied by any code: every owner step is a decision in the admin.

- **Kinds** (`src/lib/editorial/inventory.ts` `CATEGORIES`): links to deleted posts; a published item whose post is in
  the trash or gone, or no longer live; an item behind its live post; drafting or in-review items with no post; a
  status that contradicts the pipeline state; a post linked from several items; an article with no item; scheduled
  items two days past their date; items idle in a failed state for 7 days; open drafts whose post or item is gone;
  drafts generating with no active run; runs queued or running with no update for an hour; topics whose calendar
  item is gone; Git items with no post or whose post's slug differs (renamed slug); repository articles with no item;
  Git items whose repository file is gone.
- **Who resolves it.** `automatic`: the worker's reconcile tick (every 30 s) or the stuck-draft sweep fixes it, and the
  count should fall to 0 by itself. `owner`: a person decides (restore or unpublish, relink, reschedule, drop).
  `info`: nothing to fix, counted to see the size of the history.
- **Run it by hand** (read only, against a copy first):
  1. Restore a backup into a scratch database, or use a role that can only SELECT
     (`create role inventory_ro login password '…'; grant connect on database … to inventory_ro;
     grant usage on schema public to inventory_ro; grant select on all tables in schema public to inventory_ro;`).
  2. `DATABASE_URL=postgres://inventory_ro:…@host/db npm run inventory:editorial -- --site-dir ../jithendar.com --out
     editorial-inventory` (`--site-dir` adds the repository articles; without it the two file categories are skipped).
     Options: `--page-size` (500), `--max-rows` per table (20000, the report names a table cut there),
     `--stale-run-minutes`, `--stuck-draft-minutes`, `--failed-idle-days`.
  3. Read `editorial-inventory/report.md` (counts, plan, first 25 ids per kind) or `report.json` (every id). Exit 0
     means a report was written, 2 that it could not run (the connection string is never printed).
  The script opens one `REPEATABLE READ, READ ONLY` transaction with a 120 s statement timeout and pages each table by
  id, so it cannot write even with a role that could.
- **Over MCP**: `get_editorial_inventory` (seo:read) answers the same counts and plan with up to 100 ids per kind,
  without the two repository-file kinds (the web pod has no copy of the repository).
- **Metrics**: `moks_editorial_inventory_findings{category,resolution}`, `moks_editorial_inventory_truncated` and
  `moks_editorial_inventory_timestamp_seconds`, computed in a read-only transaction at most every 10 minutes.
- **Bulk changes** suggested by the plan are not automated: each needs the owner's explicit decision.

## Topic flows (D-178)

Three flows replace topic discovery (D-150), selection (D-151) and research (D-162). Topics live in
`seo_topic_candidates`: `title` and `summary` are the original words and are never changed; `status` is where the topic
is (`new` → `scheduled`, or `rejected` / `routed` / `expired`) and `validation_status` what the validator decided (`new`,
`valid`, `invalid`, `held`, `failed`). Every hand-over between runs is an atomic claim (`FOR UPDATE SKIP LOCKED`, a
lease for a run that dies). The chain runs on the workflow engine's event triggers (D-176,
`seo-agent/app/workflows/catalogue.py`): validation after a discovery run that left topics waiting, scheduling after
a validation run that left valid topics waiting. Each event carries no inputs: the next flow claims its own work.

```
find_content_topics_flow  (schedule find-content-topics, 0 * * * *)
   │  pending_validation > 0
   ▼
validate_calendar_topic_flow  (Editorial Strategist, cms-primary)
   │  valid_waiting > 0 (not after a person's single Validate)
   ▼
schedule_topic_flow  (deterministic ranking, at most five)  →  seo_editorial_calendar (calendar_created)
```

### find_content_topics_flow

Runs every hour (D-185; was every minute). Each source has its own rate limit and failure state (`seo_discovery_sources`): the plan says which
sources are due (Settings → Topic discovery → Rate limits; defaults: `news` 60, `ideas` 60, `x` 360, `gsc` 1440,
`dataforseo` empty; empty skips the source on scheduled runs while Run now still asks enabled non-paid sources;
DataForSEO always requires both seeds and an interval) and only those are asked. Existing rows with `last_attempt_at`
set and `next_due_at IS NULL` respect the effective interval immediately. A failing source is recorded `failed` and
waits 1, 2, 4 … minutes (at most 6 hours, or its interval when longer) while the others carry on. Run now (`force`)
asks every source that is on.

| Step | Source | Notes |
|---|---|---|
| plan | `GET /editorial/discovery/plan` | switch, `sources` (due, reason, failures), X token set (never the token), capabilities, budgets, open topics |
| x | `POST /editorial/discovery/x` | trends per WOEID; per query post counts (velocity) + recent search (engagement); only usable endpoints; a refusal stops X for the run and backs it off |
| dataforseo | `POST /editorial/discovery/dataforseo` | Labs keyword ideas (Live) for the seed keywords, within the monthly DataForSEO budget; ideas without search volume are dropped; metrics stored in `seo_keyword_metrics`; one `seo_sync_jobs` row `dataforseo_discovery` with the cost |
| news | content sources (RSS and news) | same ingest as news_ingest_flow (each source keeps its own fetch interval; empty checks with no due sources and no dedupe/re-embed backlog skip `news_runs`, `dedupe` and `classify`), then clusters seen or updated since the last successful read (empty runs do not advance `last_success_at`) |
| seo | `GET /editorial/discovery/seo-signals` | Search Console gaps (source `gsc`) and content ideas (source `ideas`, excluding ideas already recorded in `seo_topic_source_items`), each asked when due |
| merge | in the agent | normalize titles and keywords; same words; then cosine ≥ the model's `cluster_join_cosine`; against open topics (`mergeInto`); site match via retriever |
| store | `POST /editorial/discovery/candidates`, `/finish` | idempotent (below); new topics `status new`, `validation_status new`; `/finish` records each source's outcome and returns `pendingValidation` |

Idempotent ingestion: every source item (a news cluster, an X search, a trend by place and name, a Search Console gap,
a content idea, a DataForSEO keyword; else its normalized URL) is recorded once in `seo_topic_source_items`. An item seen
before leads to the topic it became; a topic already updated by this run (a retried request) is not counted again.
Duplicates are never stored: a topic that repeats an open calendar entry or an article published or scheduled in the
last year, or that the site already covers (not time-sensitive), is dropped with the reason, and its items are recorded
so they are not looked at again. A run that asked no source (nothing due) leaves no `seo_sync_jobs` row.

X capability states: available, rate_limited, not_permitted, needs_user_context, no_credits, unauthorized, error
(setting `x_api_capabilities`). Each X request is counted on `seo_sync_jobs` (`x_discovery`, `x_capabilities`) and
checked against `seo.x.monthlyRequestCap` before it is sent. Trend snapshots: `seo_trend_snapshots` (no post text).

Empty sources say why (D-174). A source that is on but finds nothing (or is skipped) leaves a note in the run log and on the run's row
(`seo_sync_jobs.detail.notes`, keys `x`, `dataforseo`, `news`, `gaps`, `ideas`), shown under each run on Topics and in Settings →
Topic discovery:

| Source | Note when it finds nothing |
|---|---|
| X | no bearer token; no searches and no places (and "Also search the X topic spikes topics" off, with how many there are); the endpoints are closed to the account; requests answered but no topic |
| DataForSEO | off / no seeds / no interval / credentials missing / monthly budget used up; or no ideas with search volume |
| News | no content source switched on; no new or updated story since the last run (with the items fetched, or noting no sources were due) |
| Search Console gaps | no Search Console data; no query clusters; no cluster at the minimum demand below position 15, with the largest such cluster and how many reach it but rank in the top 15 (`keywords.ts contentGapsEmptyReason`) |
| Content ideas | none waiting (new or saved), or all waiting ideas have already been imported into Topics |

A Search Console gaps failure is reported (`errors`, the run ends `partial`) instead of counting as 0 gaps. The run's
row records `trigger` `schedule` for a scheduled run and `manual` with the person for any other (from `seo_flow_runs`).

#### Candidate decisions and accounting (KAN-169, D-378)

Every raw candidate of a run gets exactly one decision, with the rule that decided it:

| Decision | Decided by | Rule |
|---|---|---|
| `created` | `/candidates` | `new_topic` (target: the new topic's id) |
| `merged_into` | `/candidates` | `same_story_as_open_topic` (the flow's `mergeInto`; target: the open topic) |
| `seen_before` | `/candidates` | `found_in_earlier_run`, `repeated_in_run`, `items_seen_before`, `same_fingerprint` |
| `already_covered` | `/candidates` | `published_or_scheduled` (target: the title it repeats), `site_covers` (target: the article's path) |
| `duplicate_of` | the flow | `exact_title`, `same_story_by_meaning` (target: the candidate kept) |
| `no_demand` | the flow | `search_volume` (detail: metric and value) |
| `unusable` | the flow | `title_under_3_characters` |
| `over_cap`, `source_error` | none today | in the vocabulary; discovery has no per-run cap, and a failing source keeps what it answered |

The flow gives each raw candidate a key (`candidateKey`: source kind, item and words, the same on a replay). The web
app records the stored candidates' decisions in the same transaction as the candidates and returns them; the flow sends
its own with `/finish`. Both go to `seo_discovery_decisions` (migration 0111), idempotent on `(run_id, candidate_key)`
(a replayed callback adds no row; the first decision stands), kept 30 days (the daily retention tick).

The ledger's `unaccounted` is signed (negative: counted twice). The run ends `accounting_error` (sync status `failed`,
error "Accounting error: …") when the funnel's steps do not add up to the raw count, a raw candidate has no decision or
more than one, or a decision names no raw candidate; `/finish` also checks that the rows recorded equal the funnel's raw
count. A run that made no new topic records `ledger.zeroResult`: per source, off, not due, provider limit, failed,
asked and returned nothing, or found N candidates all filtered (counts by decision). Calendar → Discovery → a run's
Details shows these reasons and every candidate grouped by decision, 25 a page. MCP `list_flow_runs` / `get_flow_run`
carry `discovery_decisions` (counts) and `discovery_accounting`. Metrics: `seo_discovery_decisions_total{decision}`,
`seo_discovery_accounting_errors_total`.

#### Discovery accounting errors

Alert `SeoDiscoveryAccountingError`: a run's decisions did not add up. Open Calendar → Discovery, the run's Details:
the error names the problem (candidates with no decision, counted twice, or a stray decision) and Every candidate lists
what was recorded. The run's topics are stored as usual; only its outcome is failed. A cause is a code defect (a step
that counts a candidate without deciding it): fix it with a regression test. Nothing to repair in the data; the
decisions age out after 30 days.

### validate_calendar_topic_flow

| Step | What |
|---|---|
| claim | `POST /editorial/topics/validation/claim`: up to 10 topics, new ones first, then recoverable ones; with `candidate_ids` (Topics → Validate) just those |
| context | moks-rag: the site's articles on the topic and those that may already cover its keyword (cannibalization check); the web app adds Search Console's facts about the site's own pages for its queries |
| review | the Editorial Strategist (`editorial_intelligence.strategist`, D-175; tier cms-primary; skills content-research and seo-content-optimization), 5 topics per call |
| store | code rules (`decide`) → `POST /editorial/topics/validation/result` |

| Outcome | Rule | Topic |
|---|---|---|
| valid | the strategist's verdict valid (with the Search Console rules on: no article of the site ranks for it) | `status new`, waits for scheduling |
| invalid | verdict invalid, or the Search Console / demand rules | `rejected`, or `routed` with a Content audit (`content_update.topic_research`, `content_update.topic_validation`) or Technical SEO (`cannibalization.topic_validation`) recommendation |
| held | verdict held, unknown, or skipped by the model | `status new`; claimed again after 24 hours |
| failed | the call failed (timeout, model access, budget) or crashed | `status new`, `validation_error`; claimed again after 15 minutes × 2^(attempts − 1) |

Recovery: a claim older than its lease (30 minutes) belongs to a run that died and is taken over; each topic is
claimed at most three times, then `failed` with why (a person's Validate still takes it). While a validation run holds
live claims the web app reports no pending topic, so discovery never queues validation runs behind
each other. Stored per topic: `improved_title`, `improved_description`, `angle`, `audience`, `improved_keywords`,
`validation_score`, `validation_explanation`, `validation_evidence` (only URLs the strategist was given or fetched),
`validation_model` (execution id, alias, tokens, cost, skills; never prompts) and `validation` (scores, reasons,
checks, overlap, Search Console verdict, override). Search metrics come from the sources only: the strategist judges.

### schedule_topic_flow

| Step | What |
|---|---|
| load | `POST /editorial/topics/schedule/candidates`: valid topics not on the calendar, with the validator's scores, signals, keyword metrics, category and priority |
| rank | `seo-agent/app/topic_ranking.py`, pure Python (below) |
| commit | `POST /editorial/topics/schedule/commit`: every topic's score, factors and explanation stored; the selected ones (at most five a request) claimed atomically; each gets a slot and a calendar entry under one advisory lock. With "All valid topics" (D-189) the flow sends the selection five at a time, best first, the ranking with the first request |

| Factor | Weight | From |
|---|---|---|
| SEO opportunity | 25 % | Search Console impressions and DataForSEO volume (log scale against the batch; difficulty halves volume at 100), averaged with the validator's score |
| Trending potential | 20 % | X velocity and trend rank, news sources and burst (log scale against the batch), averaged with the validator's score |
| Audience relevance | 20 % | the validator's score (relevance when missing) |
| Freshness | 15 % | 0.5^(hours since last seen / half-life): 24 hours for news, 14 days for evergreen |
| Search intent | 10 % | the validator's score |
| Editorial priority | 10 % | the owner's category priority (0–100), 0 when none |

A factor without data counts 0 and is named in the explanation. Penalties multiply the score: repeats an open calendar
entry or a recent article ×0.5, repeats a better-ranked topic of the batch ×0.6, the validator named an overlapping
article ×0.8. Ties: the validator's score, then newest, then id. The best topics in allowed categories are selected, at
most the owner's cap and never more than five, or every one of them when the owner chose **All valid topics** (D-189,
`editorial_ranking.selection.maxPerRun = "all"`; the candidates callback then serves `maxPerRun: "all"`). "All" removes
only the per-run cap: every selected topic still needs a slot under the publishing settings below, so "all" means all
that fit them in the next 90 days (the newest 500 valid topics are read per run); the rest are released and stay valid
for a later run. Every topic that gets a slot is researched and drafted straight away (or at its preparation time). Slots follow Publishing and scheduling (times, per day, per week,
minimum gap; evergreen after the preparation lead; spread categories when asked) and count scheduled posts and the
planned times of dated calendar entries. The entry (fingerprint `topic:<id>`, `pipeline_state calendar_created`,
events `topic_selected` + `calendar_created`) carries the improved title and a brief with the angle, audience,
keywords, sources and `topic` (original title and summary, score, explanation, validation). No slot in 90 days: the
topic is released and stays valid. Nothing is drafted here: writing starts as the preparation lead says, or by a person.

Settings that moved: Topic ranking keeps allowed categories, category priorities (editorial priority), at most per run
(≤ 5, or all valid topics since D-189), keyword lookups and spreading categories; its weights, intents, minimum score, "select after discovery" and the
topic-model switch are gone. Topic validation keeps its Search Console and demand rules (`enabled` now means "also apply
them to valid verdicts"); "research before planning" is gone (every topic is validated). The topic model of the SEO
feedback loop (D-156) trains over these six factors against the fixed weights and is reported, never used to rank.

## Images in drafts (D-153)

`checkImages` in pipeline.ts: the first time an item is `article_drafted`, `requestPipelineImages` asks for the owner's
article images and infographics (setting `editorial_images`; `brief.images` records each job). Every tick
`settlePipelineImages` inserts finished ones at their section's end (draft or review posts only) and marks failures.
The item moves to `images_generated` when nothing is pending and the cover exists; the note says what was added.

## Research, drafting and images (D-179)

Every calendar draft runs three flows. Since D-197 this is the only path: the Research first setting
(`editorial_research.researchFlows`) and `new_article_flow` are gone, and an old stored value is ignored. Improve and
the review queue's Regenerate start `content_research_agent_flow` with `feedback`; `draft_topic_flow` then gives the
writer the current draft and the feedback, and the writer revises it.

```
schedule_topic_flow  →  draftIfScheduled (now, or at the preparation lead; held while paused)
   ▼
content_research_agent_flow  (Editorial Researcher, cms-primary)  →  seo_editorial_research
   │  research_complete
   ▼
draft_topic_flow  (Content Writer, cms-primary)  →  seo_drafts (research_id)  →  the item's draft post
   │  draft_ready
   ▼
add_images_to_draft_flow  →  seo_draft_images  →  images_generated (tick)
```

**Research brief.** Topic and scope, search intent, summary, verified findings, claims with evidence and their
sources, sources (URL, title, publisher, date, reliability, kind), conflicts, gaps, a suggested outline, internal links
to published articles, the model and when. The researcher reads the site's articles, moks-rag, official documentation,
Search Console and the search data the DataForSEO jobs already bought (no live paid request). A source the agent never
had is dropped; a claim without a source is never verified; fewer independent sources than Research checks' minimum
makes the brief `insufficient`, and the item stops with "Research insufficient: …". Every brief is kept;
`GET /api/admin/editorial/calendar/{id}/research` returns the latest and the history (without its evidence records).

**Evidence (D-347).** A URL is not evidence. While the researcher works, every page, article passage and registry answer
its tools return is recorded; afterwards each fact is checked, without a model, against the retrieved text of the
sources it cites (its verbatim quote, or a passage with its words, numbers and versions). Only a `supported` fact is
verified; `partial`, `unsupported`, `not_retrieved` (a URL alone) and `no_source` facts stay unverified with the reason,
and the source minimum counts only sites whose text supports a fact. Sources are ranked (official documentation, release
notes, original research, technical publications, internal knowledge, this site's articles, other) and carry the version
their page documents, when they were retrieved and whether they are stale (24 months, 6 for news). The brief's
`details` (migration 0100) keep the research questions, audience, the evidence records (claim, source, retrieved
excerpt, version, time), version mismatches and stale sources. Gap research adds only supported facts, and the hand-off
keeps the draft's linked sources when the post already lists some.

**Web search (D-191).** Research checks → **Search the web** (`editorial_research.webSearch`, off by default) gives the
Editorial Researcher in this flow two more tools: `web_search` (one live Google search through DataForSEO's SERP API,
organic results, `POST /editorial/research/web-search`) and `official_site` (a vendor's or project's official site:
the first organic result for its name that is not Wikipedia, social media, code hosting or a Q&A site, recorded as its
registrable domain, `POST /editorial/research/official-site`). The hosts of the run's results, and its official sites,
may then be read with `fetch_allowlisted_docs` for that run only (`POST /fetch-docs` with `runId`; still https, every
hop checked, private addresses refused). Each search is a `seo_sync_jobs` row (`dataforseo_research`, correlation id =
run id) with the query, results and cost, and counts against the DataForSEO monthly budget. **Web searches per
research** (`webSearchMaxPerRun`) caps one research; empty = no cap beyond that budget. The gate: when the run searched
the web, a page found that way counts towards the minimum only when it is official (a documentation site the crews may
always read, or a confirmed vendor site); the topic's own sources and pages the run did not find through search count as
before. Sources count by host, as since D-152 (D-193 undid D-191's one-site-per-domain rule, which left vendor-only news
one short), and this site's own full URL counts as its path ("this site"), not as another site.

**Search fixes (D-193).** DataForSEO's Google items can carry Google's redirect link (`google.com/goto?url=…`, domain
google.com) instead of the page; each is followed (Google hosts only, ≤ 3 hops, 5 s) and dropped when it does not lead
off Google. A search left with fewer than three results also asks DataForSEO's Bing SERP (one more request).
`official_site` asks both engines and takes the first non-excluded candidate in their top five that both show (one
engine alone when the other has nothing). The researcher is told the owner's source minimum for the item and asked to
list every supporting source of a fact (`more_source_urls`); prompt version `+min`.

**Researcher output limit (D-189).** Research checks → Researcher output limit (`editorial_research.researcherMaxTokens`,
256–64,000, default 8,192: the limit the agent always had) is the Editorial Researcher's max_tokens in this flow; the
calendar brief carries it as `researchRules.researcherMaxTokens`. The researcher's task gets a length rule with that
limit and what a stored brief keeps (`BRIEF_LIMITS` in `content_research.py`: 80 facts, 60 sources, 60 findings, 20
conflicts, 30 open questions, 30 headings, 20 internal links; these were already the brief's caps), and asks for short
evidence, no fact repeated as a finding, and fewer well-sourced items when space runs short (prompt version
`agents-v2+length`). An answer cut off at the limit is still a failed research: no partial brief is stored, the brief
is `failed` and the item shows "The research did not finish: researcher truncated: output cut off at max_tokens=N (the
researcher output limit is N tokens: raise it in Editorial → Settings → Research & writing → Research checks)".

**When.** Every entry schedule_topic_flow schedules is drafted right away (status `drafting`), or at its preparation
time when a lead is set.

**Draft.** Written from the verified claims and the brief's sources only, checked (lengths, slug, focus keyword,
content type, sources), its marked commands run in the lab, and validated like every new article; one more attempt
with the problems, then failed. A command that fails in the lab is an error flag: the item stops at
`validation_failed` and is not scheduled until a person fixes the draft. The
hand-off fills the post's empty search fields (focus keyphrase, social title and description, sources, tags; the
excerpt as description when it fits), never the canonical URL or the category, and requests no cover: the images
flow makes it. The topic as planned and as written are both kept in the draft.

**Images.** The cover, then technical diagrams and section illustrations from the Images in drafts settings, in
section order, through the site's image generation (diagrams are infographics the site draws; their spec stays
editable). Each image is recorded with filename, alt text, title, caption, description, credit, size, file size and how
it was made; alt text that reads like keywords or is missing is flagged, and an illustration without alt text is not
inserted. Images wait their turn under Media's limit on generations at once. The tick follows them: it waits for the
flow while it runs (or 10 minutes after the draft if none started), then plans them itself; only the cover is needed
to move on; Retry images asks again for failed ones. `GET /api/admin/editorial/calendar/{id}/images` lists them.

## Calendar views (D-155, D-306, D-313, D-314, D-315)

Editorial → Calendar is the content list. Topics are its status and validation filters, and each item's pipeline (run,
images, score, five states, Review or Quality report, Retry images, Cancel, the Publication panel) and its quality checks
and approval are in its row details. Planner, Discovery (the funnel and discovery activity), Review queue, Results and
Promotion are the Calendar's menu sub-items, each a page of its own with dropdown filters (D-315). The old
`/admin/calendar/topics`, `/pipeline` and `/pipeline/{id}` addresses redirect to the list; old Calendar section links and
the old `/admin/review`, `/admin/promotion`, `/discovery` and `/results` filters move to the sub-page's own keys.
One draft's review page, `/admin/review/{draftId}`, stays its own page.

Retry images: `POST /api/admin/editorial/items/{id}` with `{"action": "retry_images"}`. It asks for a new cover when
the post has none, clears `brief.images` and moves the item back to `article_drafted`. If the cover cannot be
requested, it returns 422 with the reason and the state is unchanged.

## SEO feedback loop (D-156)

- `captureTopicOutcomes` (daily SEO `outcomes` job, and editorial_feedback_flow's first step) adds a
  `seo_topic_outcomes` row for each published calendar article.
- It fills `d7` (days 1–7), `d28` (days 1–28) and `d56` (days 29–56) from Search Console and GA4, once the synced data
  covers each window.
- editorial_feedback_flow then trains the topic model (agent `app/seo_ml/topics.py`) and stores it through
  `/editorial/feedback/model`. It is active only when it beats the owner's weights on held-out articles.
- Editorial → Results shows the outcomes, the groups by source and category, and the models.

## Article quality validation and human review (D-180)

Editorial → Settings → Research & writing → Quality review (`setting` key `editorial_quality`). Off by default: the pipeline then
validates as above (D-148), and a check run starts only from an item's quality report (Check again).

With the gate on, an item at `images_generated` gets a **check run** (`src/lib/editorial/quality/`, migration 0077) of
its post as it is now:

1. **Rules** (web app, at once, `checks.ts ruleChecks`): content (research sources, the crew's fact-check, duplicate
   content, readability, structure), SEO (title and H1, meta description, slug, focus keyphrase, canonical, Open Graph,
   structured data, internal links, cannibalization), images (cover, requested assets, broken references, alt text,
   dimensions, file size, attribution, duplicates) and workflow (validated topic, calendar association, duplicate
   scheduling, planned date, approval status, the publishing checks).
2. **Visual Auditor** (`visual_auditor_flow`, cms-vision, skills image-seo + technical-diagram-review): each image's
   actual file (`GET /editorial/quality/runs/{id}/images/{key}`, a downscaled JPEG) with its alt text, caption and the
   text of its section: relevance, accuracy, alt text, caption, sharpness, crop, shape, legibility; for infographics,
   whether they say what the section says. A broken reference is failed without a model call.
3. **Editorial Quality Reviewer** (`editorial_quality_flow`, cms-primary, skills fact-checking, content-quality-review,
   seo-content-optimization): unsupported claims (quoted), technical accuracy (technical articles only), search intent,
   relevance, completeness, originality, a verdict.

Each check stores passed / failed / warning / unverified / skipped with its explanation, evidence, check version and
time (`seo_quality_checks`); each image's audit is a row of `seo_visual_audits`. A source that cannot start, or whose
flow run ends without reporting (the worker asks the agent each tick), gets every one of its checks as **unverified**;
a vision failure is never a pass. With nothing pending the run is `ready_for_review` (every mandatory check passed) or
`blocked`. Blocked: the item goes to `validation_failed` with the reasons; editing the post checks it again (manual
correction → re-audit); Check again re-runs without an edit. Ready: the item waits at `ready_for_review` until a person
approves it on Editorial → Pipeline → the item (`/admin/calendar/pipeline/{id}`). Approval is stored on the run
(so on that version of the post: `content_hash`), recorded in the item's history and the audit log, and moves the
item to `content_validated`; the publishing policy then applies as before. Nothing here publishes, and no audit changes
an image, alt text or post.

The owner's limits (all empty at first, so not checked): minimum image width and height, maximum image file size,
duplicate-content similarity. `qualityGate({calendarId})` / `visualAuditGate` (gate.ts) are what other code reads:
`passed` only for a complete run about the current content; `approval` only for that same run.

## Metrics, logs and traces (D-157)

Dashboard *MOKS-CMS – Editorial AI Automation* (mrjithendar/monitoring,
`dashboards/private/Jithendar.com/jithendar-com-editorial-automation.json`).

- **Web app** (`src/lib/metrics.ts`, job `jithendar-com`):
  - Counters, per pod: state changes (`moks_editorial_transitions_total`), the worker's editorial tick (duration,
    outcome and what it did), publishing held by a check, images in drafts, X requests by endpoint and outcome, and
    measured outcome windows.
  - Gauges, read from the database at scrape time: items per state and the oldest item's wait in each open or failed
    state, topics per status, pause and policy, discovery health, X endpoint answers and requests this month, the
    topic model, and outcome counts.
- **SEO agent** (`seo-agent/app/metrics.py`, job `seo-agent`; run pods hand their counts to the manager, D-114):
  - `seo_editorial_topics_found_total{source}`;
  - `seo_editorial_topics_planned_total{planned_by,outcome}`;
  - `seo_editorial_topic_model_trainings_total{result}`.

  Flow runs keep `seo_flow_runs_total`.
- **Logs:** web lines with `operation` `editorial_*` (state, tick, images, ranking, feedback) and `x_capabilities`.
- **Traces:**
  - the web app's `editorial.tick` span, with its drafted, advanced and scheduled counts;
  - the agent's `flow.<flow>` and `flow.<flow>.<step>` spans in each flow-run pod;
  - the X API, LiteLLM and callback requests, traced as `fetch` spans.
