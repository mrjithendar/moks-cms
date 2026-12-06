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
| `images_generated` | tick: post has a cover and no image job is running | tick: `content_validated` / `validation_failed` |
| `content_validated` | tick: `publishIssues` empty, no fact-check errors, cover present | policy |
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

`publishDuePosts` (every 30 s) handles each due post on its own. For an automation-scheduled post:

1. paused → skipped (note on the item); it goes out after Resume;
2. waiting for its backoff after a failed attempt → skipped;
3. `publishIssues` + cover check → if anything fails, the post goes back to draft, `validation_failed`, audit
   `seo.calendar.publish_held`;
4. published → the item becomes `published` at once (`calendarPublished`).

A publishing error is retried after 1, 2, 4 and 8 minutes; the fifth failure puts the post back to draft
(`publish_failed`, audit `seo.calendar.publish_failed`). Person-scheduled posts are retried every tick as before.

## Preparation lead

`preparation.leadHours` (empty by default): a dated item starts writing that many hours before its publication time
(the editorial tick starts it, at most 20 items per tick); empty = as soon as it has a date. News is always written at
once. Without the SEO agent (legacy mode) nothing is started.

## Emergency pause

Settings, or Pause / Resume on the calendar (`POST /api/admin/editorial/pause`, admins, audit `editorial.pause` /
`editorial.resume`). Records who and when.

**While paused, also stop writing and images** (`pauseStopsWork`, off by default, D-184). Pause alone stops automatic
scheduling and publishing; with this on, the work that spends model budget stops too:
- no draft starts on its own: preparation time (the tick), a date picked for an item, news topics, content ideas. The
  item is put on the calendar with the note "Writing waits …" and `brief.writingDeferred`; a news topic is recorded by
  its flow as scheduled (no run);
- no image job starts: not the automatic cover when a draft that was already being written is handed off, and not the
  tick's image step. A drafted item without its cover stays `article_drafted` with the note "Images wait …"; one whose
  cover is there (a person added it) still moves on, and finished images are still placed.

After Resume the tick writes every held-back item at once (whatever the preparation lead) and requests the covers that
waited. Generate draft and the other buttons a person presses are never held back.

## Operations

- Is the tick running? `log` lines `operation=editorial_tick` and `operation=editorial_state`; items stuck in
  `article_drafted` with "Waiting for N image jobs" point at the image jobs (Media → Generate, AI & SEO → Runs).
- Why was a post not published? The item's note and `seo_calendar_events`; audit actions `seo.calendar.publish_held`,
  `seo.calendar.publish_failed`.
- Roll back: pause first (the pre-D-148 code schedules every dated item by itself), then the app, then
  `src/db/rollback/0068_editorial_automation.down.sql`.

## Topic discovery (D-150)

`editorial_discovery_flow` (agent; Settings → Editorial calendar → Topic discovery; Run now or a schedule):

| Step | Source | Notes |
|---|---|---|
| plan | `GET /editorial/discovery/plan` | switch, X token set (never the token), last capability check, monthly budget, sources, open topics |
| x | `POST /editorial/discovery/x` | trends per WOEID; per query post counts (velocity) + recent search (engagement); only usable endpoints; refusal stops X for the run |
| news | content sources | same ingest as news_ingest_flow, then recent clusters (new / update candidate) |
| seo | `GET /editorial/discovery/seo-signals` | Search Console gaps (Content & links thresholds), content ideas |
| merge | in the agent | same words; then cosine ≥ the model's `cluster_join_cosine`; against open topics (`mergeInto`); site match via retriever |
| store | `POST /editorial/discovery/candidates`, `/finish` | `seo_topic_candidates` (status discovered), `seo_sync_jobs` row `editorial_discovery` |

X capability states: available, rate_limited, not_permitted, needs_user_context, no_credits, unauthorized, error
(setting `x_api_capabilities`). Each X request is counted on `seo_sync_jobs` (`x_discovery`, `x_capabilities`) and
checked against `seo.x.monthlyRequestCap` before it is sent. Trend snapshots: `seo_trend_snapshots` (no post text).

Empty sources say why (D-174). A source that is on but finds nothing leaves a note in the run log and on the run's row
(`seo_sync_jobs.detail.notes`, keys `x`, `news`, `gaps`, `ideas`), shown under each run on Topics and in Settings →
Topic discovery:

| Source | Note when it finds nothing |
|---|---|
| X | no bearer token; no searches and no places (and "Also search the X topic spikes topics" off, with how many there are); the endpoints are closed to the account; requests answered but no topic |
| News | no content source switched on; no new or updated story since the last run (with the items fetched) |
| Search Console gaps | no Search Console data; no query clusters; no cluster at the minimum demand below position 15, with the largest such cluster and how many reach it but rank in the top 15 (`keywords.ts contentGapsEmptyReason`) |
| Content ideas | none waiting (new or saved) |

A Search Console gaps failure is reported (`errors`, the run ends `partial`) instead of counting as 0 gaps. The run's
row records `trigger` `schedule` for a scheduled run and `manual` with the person for any other (from `seo_flow_runs`).

## Topic validation (D-161)

A quality gate inside `shortlist` (lib/editorial/validation.ts): a topic that passes the owner's selection rules, or
that a person picked, is checked before it is selected. Settings → Editorial calendar → Topic validation; off by default.

| Check | How | Outcome |
|---|---|---|
| Search Console | the topic's queries (title, keywords, idea target query, gap queries) matched with the site's queries over 28 days, word order and stop words ignored | one article in the top 20 → `update_existing`; two or more → `technical`; none → passes |
| Demand | Search Console impressions or search volume ≥ the owner's minimum (either one); both empty = not checked | below → `rejected`; no data → the owner's choice |
| News | time-sensitive topics skip both | `valid` |
| Add anyway | a person's override on the topic | `valid`, recorded |

| Outcome | Topic status | Where it shows |
|---|---|---|
| `valid` | `selected` (then planned) | the brief's `topic.validation` |
| `update_existing` | `routed` | `content_update` recommendation on the article: Content audit (Open recs), Recommendations |
| `technical` | `routed` | `cannibalization` recommendation: Technical SEO → From topic validation, Recommendations |
| `rejected` | `rejected` | Topics → Rejected, with the reason |

The topic keeps the verdict (`validation`, `validated_at`, `recommendation_id`); its content idea is dismissed. Add
anyway: `POST /api/admin/editorial/topics/{id}` `{"action": "override", "reason": "…"}` (audit
`editorial.topic.override`), then selection runs for it. Metric `moks_editorial_topic_validation_total{outcome}`.

## Topic research (D-162)

With "Research each topic before it is planned" (setting `editorial_validation.research`), a selection run that has
selected topics hands them to `topic_validation_flow` and stops; that flow plans only the valid ones.

| Step | What |
|---|---|
| load | `POST /editorial/validation/topics`: the topics (scored, not stored), their queries, the categories, the research minimums |
| context | moks-rag: passages of the site's articles, the articles that may already cover the keyword (cannibalization check), the author's repositories when `RAG_REPOS_COLLECTION` is set |
| review | Topic validation crew, one topic per run: premise, substance, verdict, facts and caveats (tools: vector_search, read_article, fetch_allowlisted_docs) |
| report | code rules (`decide`) → `POST /editorial/validation/result` |
| plan | plan on: the valid topics → planning crew → calendar (as selection does) |

| Outcome | Rule | Topic |
|---|---|---|
| valid | verdict valid, premise not false, sources at or above Research checks' minimum | stays selected (planned when the flow plans) |
| update_existing | verdict update_existing, or substance section, with a published article named (else the flagged overlap) | routed: `content_update` recommendation, rule `content_update.topic_research` |
| rejected | premise false, verdict reject, or fewer independent sources than the minimum | rejected |
| held | no finished review, an unknown verdict, or no article named | unchanged: checked again at the next run |

The research (`validation.research`: outcome, reason, premise, facts, caveats, sources, run) is shown on Topics; its
facts and caveats are added to the calendar entry's notes, which the Editorial crew reads. Topics → Check runs the flow on
one topic with `plan: false`. Metric `seo_editorial_topic_research_total{outcome}`.

## Images in drafts (D-153)

`checkImages` in pipeline.ts: the first time an item is `article_drafted`, `requestPipelineImages` asks for the owner's
article images and infographics (setting `editorial_images`; `brief.images` records each job). Every tick
`settlePipelineImages` inserts finished ones at their section's end (draft or review posts only) and marks failures.
The item moves to `images_generated` when nothing is pending and the cover exists; the note says what was added.

## Calendar views (D-155)

Editorial calendar has three tabs:

- **Calendar**: the month view and list.
- **Pipeline** (`/admin/calendar/pipeline`): the automation overview for the last 7 or 30 days (`automationOverview`)
  and every item by group. Needs attention shows the reason; each row has its run, images, score and last six events,
  with Generate again, Retry images, Cancel and Preview / edit.
- **Topics** (`/admin/calendar/topics`): discovery runs (`discoveryRuns`, from `seo_sync_jobs` `editorial_discovery`)
  and candidates by status, with Select, Reject and Restore.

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
- Editorial calendar → Results shows the outcomes, the groups by source and category, and the models.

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
  - `seo_editorial_research_gate_total{result}`;
  - `seo_editorial_topics_planned_total{planned_by,outcome}`;
  - `seo_editorial_topic_model_trainings_total{result}`.

  Flow runs keep `seo_flow_runs_total`.
- **Logs:** web lines with `operation` `editorial_*` (state, tick, images, ranking, feedback) and `x_capabilities`.
- **Traces:**
  - the web app's `editorial.tick` span, with its drafted, advanced and scheduled counts;
  - the agent's `flow.<flow>` and `flow.<flow>.<step>` spans in each flow-run pod;
  - the X API, LiteLLM and callback requests, traced as `fetch` spans.
