# Performance intelligence: SEO strategy and content performance audits (D-182)

Two CrewAI flows that read the site's search and analytics data and recommend changes. They never make a change
themselves: every recommendation waits in **SEO → Recommendations** for a person, and a crew recommendation cannot
feed an automatic draft until that person approves it.

| Flow | Agent (Phase 3, D-175) | Models | Skills (D-177 assignments) | What it produces |
|---|---|---|---|---|
| `seo_strategist_flow` | SEO Strategist (`editorial_intelligence.seo_strategist`) | `cms-primary` | seo-content-optimization, seo-performance-analysis, internal-linking | A strategy report: new topics and changes to existing articles, each citing its facts |
| `content_performance_audit_flow` | Content Performance Analyst (`performance_intelligence.performance_analyst`) | `cms-fast` to classify, `cms-primary` to analyse | content-performance-analysis, seo-performance-analysis | A report for one window (7, 30, 60 or 90 days): every article's numbers and labels, an in-depth look at the ones that need it, recommendations |

Code: `seo-agent/app/agents/performance.py` (task variants and checks), `seo-agent/app/flows/seo_strategy.py`,
`seo-agent/app/flows/performance_audit.py`; web app `src/lib/seo-intel/performance/` (data, freshness, store, read).

## Data: what each number is

Every number handed to an agent, stored in a report or attached to a recommendation as evidence carries a **basis**:

| Basis | Meaning | Examples |
|---|---|---|
| `actual` | measured | Search Console clicks, impressions, average position, CTR computed from them; GA4 sessions, engaged sessions, engagement time, views; DataForSEO's live Google rank (a check of the real results page); the CMS's dates and paths |
| `estimate` | not a measurement | DataForSEO search volume, keyword difficulty and CPC; query intent labels; the CTR yardstick for a position (`expectedCtr`); query clusters (a model's grouping) |
| `missing` | no data for that period | a source never synced, not connected, a window it does not cover, an article not yet published in the previous window. The value is **null, never 0** |

A covered day with no impressions or sessions is an actual 0 (Search Console and GA4 leave such pages out). CTR and
average position are missing when there were no impressions; engagement rate and time are missing when there were no
sessions. An article published part-way through the previous window keeps its previous value, with the note
"published …, so live for only part of it".

The agents are told the rule (`_BASIS_RULE` in `performance.py`): say which kind of number a statement rests on, never
present an estimate as a measurement, never read missing as zero, and use only numbers from the input.

### Sources

- **Search Console** (`seo_gsc_daily_totals`, `seo_gsc_page_daily`, `seo_gsc_query_daily`), **GA4**
  (`seo_ga4_page_daily`), the URL map (`seo_url_map`, so an article's old URLs count for it), the **published posts**,
  query intents (`seo_query_intents`), **DataForSEO** keyword data (`seo_keyword_metrics`) and live ranks
  (`seo_serp_ranks`), query clusters (`seo_ml_query_clusters`, `seo_query_clusters`).
- The existing **recommendation rules** (`runRules`: low CTR, striking distance, decay, content gaps, internal links,
  outdated references, stale cornerstones) and **content audit** checks (`auditArticle`: outdated technology, search
  intent). Reused, not re-implemented.
- **Thresholds** are the ones already in SEO settings (low CTR, decay, striking distance). They are written for 28
  days and scaled to the window's length (`× days / 28`). No new threshold was added.

These flows only read what other jobs store. Keyword refresh (`keywords_refresh_flow`, `dataforseo_keywords_flow`),
rank tracking (`serp_ranks_flow`) and backlink monitoring (`backlinks_flow`) stay separate jobs on their own schedules.

### Windows and comparisons

The window ends on the latest day Search Console has data for (GA4's latest when Search Console has none), not today,
so Search Console's 2–3 day lag never reads as a drop. The previous window is the same length, just before it
(`periodsFor`). The strategist uses the rules' 28 days against the 28 before.

A metric whose source covers only part of a window says so ("Search Console covers 5 of 7 days"). The decay signal is
given only when both windows are fully covered and the article was live for all of the previous one.

### Freshness

`dataFreshness` reports, for Search Console, GA4, DataForSEO keyword data, DataForSEO live ranks and the CMS: whether it
is set up, the latest day with data and its age, how many days of the window it covers, and how its last sync ended.
`state` is the first that applies: `not_configured`, `no_data`, `last_sync_failed`, `no_rows` (the last sync wrote
nothing), `ok`. No "stale after N days" threshold is applied: the reports show the age, and the agents are given the
freshness lines first and asked to name the gaps (`data_gaps`). Every report stores the freshness it was made with.

## seo_strategist_flow

1. **gather** (`POST /performance/strategy/data`): numbered facts `F1…`, each with its numbers and their basis:
   - site totals;
   - the rules' strongest findings (12 per category, by the rules' own score);
   - the top 40 queries, each with:
     - its previous period;
     - its live Google rank;
     - volume, difficulty and CPC (estimates);
     - its intent and cluster;
   - the top 15 clusters;
   - up to 12 queries that two or more articles get impressions for (cannibalization).

   It also returns the published articles and the freshness lines. Without Search Console data the status is `no_data`.
2. **strategize**: the SEO Strategist on `cms-primary` (tag `task:seo`). It may use `vector_search` and
   `gsc_queries_for_topic`. It returns a summary, recommendations and data gaps. The recommendation kinds are:
   - `new_topic`, with a working title and the query it serves;
   - `refresh`, `metadata`, `content_expansion`, `internal_linking`, `cannibalization` and `intent_alignment`, each on one published path.
3. **check** (`check_strategy`, deterministic). An item is left out, with the reason, when:
   - it cites no fact it was given;
   - it targets a path that is not a published article;
   - it is a new topic with no title or query;
   - it uses a number its cited facts do not contain (dates must be the period's dates, written whole);
   - it repeats an earlier item.
4. **store** (`POST /performance/strategy`): the report and the kept items, as pending recommendations.

The recommendations carry evidence rows built from the cited facts. A fact without numbers (a cannibalization line) is
quoted as text.

A budget refusal or a failed model call stores a `partial` report with the reason and no recommendations. With no Search
Console data the flow calls no model and stores a `no_data` report with the freshness.

## content_performance_audit_flow

Inputs:

- `window_days`: 7, 30, 60 or 90, required.
- `deep_max`: how many articles get the in-depth analysis in one run. Empty means every flagged article, 0 means none
  (labels only). The owner sets it on the schedule; no number is preset.

One run per window at a time (lock `window:<days>`).

1. **gather** (`POST /performance/audit/data`). For every published article, the window and the window before:
   - its metrics: clicks, impressions, CTR, position, the CTR yardstick, sessions, engaged sessions, engagement rate
     and time, views, age;
   - its top 10 queries, with intent and DataForSEO volume and difficulty;
   - its signals: `high_impressions_low_ctr`, `decay`, `striking_distance`, `outdated_references`, `intent_hint`,
     `new_in_window`.

   It also returns the site's totals, the distribution (p25, median, p75) across articles, the scaled thresholds, the
   coverage and the freshness.
2. **classify**: the analyst on `cms-fast` (tag `task:performance-analysis`, no tools), 20 articles per call. It
   gives each article labels, and the possible labels are:
   - `high_performing` and `low_performing`, relative to the distribution;
   - `growing` and `declining`;
   - `high_impressions_low_ctr`, `content_decay` and `outdated_references`;
   - `intent_mismatch`;
   - `insufficient_data`.

   Each label is checked against the article's numbers (`check_labels`):
   - `growing` and `declining` need a measured change (an actual value and an actual previous value);
   - performance labels need a measurement;
   - `outdated_references` needs the content audit's signal;
   - `intent_mismatch` needs queries.

   The signals' own labels are added even when the model leaves them out. An article the model skipped with no
   measurement is `insufficient_data`.
3. **analyse**: the analyst on `cms-primary`, one article at a time, for the flagged articles. An article is flagged
   by an attention label or by the model's own `deep_analysis`. They run most impressions first, up to `deep_max`.
   With `read_article` and `gsc_queries_for_page`, the analyst returns:
   - health;
   - findings: metric, observation, the numbers and their basis;
   - recommended changes;
   - whether a refresh is needed;
   - outdated references;
   - intent mismatch;
   - a summary.

   `check_audit` keeps only findings and changes whose numbers are in that article's input. A summary with an invented
   number is blanked.
4. **store** (`POST /performance/audit`): the report, every article's labels and metrics (`seo_performance_articles`),
   and the recommendations (evidence: the article's metrics with their basis).

A budget refusal stops every later model call. The measurements, the signal labels and whatever was analysed are
still stored, as `partial`. With no Search Console or GA4 data at all, no model is called and a `no_data` report is
stored.

## Models and skills

The two agents keep their catalogue identity (role, goal, backstory, key, metrics). A **task variant**
(`dataclasses.replace` of the catalogue spec, passed to `run_agent`) changes only the job, its input and output
schemas, its tools and its tier: `SEO_STRATEGY` (primary), `CLASSIFY` (fast, no tools), `DEEP_AUDIT` (primary).
`run_agent` accepts such a spec and refuses one whose `<crew>.<agent>` is not in the catalogue.

The tiers resolve as for every agent (D-175):

1. `run_agent(model=…)`;
2. `SEO_CREW_MODELS["<crew>.<agent>"]`;
3. `CMS_MODEL_PRIMARY` / `CMS_MODEL_FAST`;
4. `LITELLM_MODEL` / `LITELLM_MODEL_FAST`.

A `SEO_CREW_MODELS` entry for the analyst applies to both of its tasks: leave it unset to keep fast classification and
primary analysis apart.

Skills come from the D-177 registry (`app/data/skill_assignments.yaml`). The run tags keep every skill each agent is
assigned:

- `task:seo` gives the strategist seo-content-optimization, seo-performance-analysis and internal-linking;
- `task:performance-analysis` gives the analyst content-performance-analysis and seo-performance-analysis.

## Governance: recommendation-only

- The store callbacks write `seo_performance_reports`, `seo_performance_articles` and `seo_recommendations` with their
  evidence, and nothing else. No post, metadata, canonical URL, publication date, schedule, draft, link suggestion or
  setting is written; nothing is republished. `auto_links_flow` publishes link suggestions on its own, so these flows
  never write `seo_internal_link_suggestions`.
- Crew recommendations are rows of the existing Recommendations list:
  - `origin = 'crew'`, `report_id`;
  - `rule_key` is `crew.<report kind>.<kind>`;
  - the crew's reasoning goes in the AI explanation, with the prompt version.

  Each kind is filed under an existing category:

  | Kind | Category |
  |---|---|
  | `new_topic` | `content_gap` |
  | `refresh` | `content_decay` |
  | `metadata` | `low_ctr` |
  | `content_expansion` | `striking_distance` |
  | `internal_linking` | `internal_links` |
  | `cannibalization` | `cannibalization` |
  | `intent_alignment` | `content_update` |
- Confidence follows the evidence: high when every number is measured, medium when estimates are mixed in, low when
  none is measured.
- A recommendation a person already approved or rejected is never changed by a later run (`storeCandidate`); a
  pending one is refreshed. Storing the same run twice replaces its report (a retried callback is not a second report).
  A recommendation for an article that is no longer published is dropped.
- **Approval before any change.** A pending recommendation in an auto-eligible category would normally feed the weekly
  drafts. A crew recommendation does not, until a person approves it. The gate
  `origin <> 'crew' or review_status = 'approved'` sits in four places:
  - `eligibleRecommendations` and `weeklyDrafts` (`drafts.ts`);
  - `weeklyCandidates` (`seo-agent/callbacks.ts`);
  - `proposeOptimizations` (`optimize.ts`).

  An approved recommendation becomes a draft, and the draft still needs a person's approval before anything is
  published (D-56).
- The Recommendations page names the agent that proposed a crew recommendation, says nothing changes until it is
  approved, and shows each evidence number's basis (measured, estimate, missing).

## Schedules

Both flows are schedulable (CrewAI console → Schedules) and can be started from Run. Neither has a built-in schedule.
For the daily audit, add a schedule for `content_performance_audit_flow` with inputs such as `{"window_days": 30}`. A
schedule per window is allowed: the lock is per window. The owner picks the times, windows and `deep_max`.

## Storage (migration 0079)

| Table or column | What |
|---|---|
| `seo_performance_reports` | one per run and kind: kind (`seo_strategy`, `content_performance`), window_days, run_id, status (`complete`, `partial`, `no_data`, `failed`), as_of, periods, freshness, summary, analysis, check (what was left out and why), usage (executions, models, tokens, cost), number of recommendations |
| `seo_performance_articles` | one per report and article: path, labels, metrics (with basis), deep, health, summary, findings, refresh_needed |
| `seo_recommendations.origin` | `rules` (default) or `crew` |
| `seo_recommendations.report_id` | the report that last proposed it (set null when the report is deleted) |
| `seo_recommendation_evidence.basis` | `actual`, `estimate`, `missing`; null for rules evidence written before D-182 |

Rollback: `src/db/rollback/0079_performance_intelligence.down.sql`.

Read side for an admin page (Phase 10): `listPerformanceReports({kind, limit, offset})` and
`getPerformanceReport(id)` in `src/lib/seo-intel/performance/reports.ts`. There is no reports page in this phase; the
recommendations are reviewed in the existing Recommendations list.

## Internal API (agent → web app)

| Route | Body | Answer |
|---|---|---|
| `POST /performance/audit/data` | `{runId, windowDays}` | window data + `freshness` + `status` (`ok`, `no_data`) |
| `POST /performance/audit` | report, `windowDays`, `articles`, `recommendations` | `{reportId, recommendations: {created, refreshed, reviewed, dropped}, articles}` |
| `POST /performance/strategy/data` | `{runId}` | facts, articles, counts, `freshness`, `status` |
| `POST /performance/strategy` | report, `recommendations` | `{reportId, recommendations}` |

The bodies are checked with zod. A recommendation needs at least one piece of evidence, each with a basis. Kinds
outside the list are refused, and so are windows other than 7/30/60/90.

## Tests

- `seo-agent/tests/test_performance_intelligence.py`:
  - registration, inputs, task variants, tiers and skills;
  - metric facts (missing stays empty; no change for estimates);
  - evidence rows;
  - the label, audit and strategy checks, including dates matched whole and numbers borrowed from an uncited fact;
  - both flows end to end with a fake LLM and web app:
    - stored payloads;
    - tiers per step;
    - `deep_max`;
    - budget refusal → partial;
    - no data → no model call;
    - nothing changed on the site.
- `tests/seo-performance-intelligence.test.ts` (PGlite):
  - window metrics with actual, missing and estimates, coverage, an article not yet published, a partial previous
    window, GA4 only, no data;
  - freshness states;
  - strategy facts;
  - the store callbacks (pending crew recommendations, evidence basis, idempotent per run, reviewed left alone,
    unpublished dropped, posts unchanged, contract refusals);
  - the approval gate in `eligibleRecommendations` and `weeklyCandidates`;
  - the Recommendations page.
