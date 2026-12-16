## D-343 Topic validation outcomes and explainable opportunity scoring (Phase 05, 2026-12-15)

**Asked.** The owner's Phase 05: review `validate_calendar_topic_flow` and the topic ranking, add an explainable,
configurable opportunity score (proposed Search demand 20 %, Topical relevance 20 %, Content gap 20 %, Ranking
opportunity 15 %, Trending signals 10 %, Business value 10 %, Original evidence potential 5 %), check each topic
against twelve criteria, record a topic record per topic, support seven outcomes, tell unavailable data from a real
zero, never reject an emerging technical topic only for missing search history, let authorized editors override with
an audited reason, use LiteLLM and CrewAI, prefer deterministic ranking, and test that decisions are explainable and
reproducible.

**Found.** Validation already ran the Editorial Strategist (LiteLLM alias `cms-primary`) and the Search Console gate
(`judge`), and scheduling already ranked topics with `weights-v1` (six fixed factors, `seo-agent/app/topic_ranking.py`).
That ranking counts a missing factor as 0, so a topic with no search history ranks below any topic with a little. The
override (`Add anyway`) recorded who and why, but not what validation had decided, and Reject recorded no reason.
There was no outcome for a merged duplicate or a refresh, and no per-topic breakdown in the UI.

**Weights against history.** Production (read-only, 2026-12-15): 21 published calendar items, almost all published in
the last two weeks, none with 28 days of Search Console data; many carry "demand unmeasured". There is not enough
outcome data to fit or test weights, so the proposed weights are the defaults, editable in Editorial Settings →
Topic ranking, and the evaluation is to be repeated once published topics have 28 days of clicks (the topic model's
AUC needs the same window).

**Done.**

- `src/lib/editorial/opportunity.ts` (pure): seven factors, each `measured` (search volume, Search Console impressions
  and positions, discovery signals, category priority), `judged` (strategist's 0–1 judgement) or `unavailable`, with
  a basis in words. The score is the weighted mean of the available factors only; `coverage` says how much of the
  weight had data, and the explanation names the factors left out ("left out, not counted as 0"). The score is
  recomputed when read, so a weight change re-scores every topic. `rankByOpportunity` is a total order (score,
  coverage, validation score, last seen, id).
- Weights: `rankingSettings.opportunityWeights` (whole numbers, sum 100; invalid or missing → defaults). No migration.
- Outcomes: New, Valid, Invalid, Held for review, Failed, Merged with existing topic, Existing article refresh
  recommended, derived from the stored status and `validation` (`topicOutcome`).
- Validation callback: a valid topic whose original or improved title near-duplicates an older open topic is merged
  into it (sources joined, audit `editorial.topic.merged`); a valid topic with source availability below 0.25 is held
  for review; an emerging topic (first seen within 30 days from X or news, or with trend signals) skips the
  no-demand-data rejection. Each topic stores its record (original and improved title, keywords, category, intent,
  audience, angle, content type), the factors, weights and score at validation, and twelve checks (pass, warn, fail,
  or no data).
- Strategist (`agents-v2`): four more 0–1 judgements (technical relevance, practical value, source availability,
  evidence potential), a search intent and a suggested category. They travel in a new `assessment` object so an older
  web app ignores them; an older runner's result is still accepted (defaults).
- Editor decisions: Reject and Add anyway require a reason (5 characters or more) and store
  `validation.editorDecision` with who, when, why and what validation had decided; the audit entry holds before and
  after.
- UI: the Calendar record's expandable details show the outcome, record, score breakdown and checks; Reject and Add
  anyway ask for the reason inline. Editorial Settings → Topic ranking gains the weight inputs. No tabs or new menu.
- Not changed: `schedule_topic_flow` ranking (`weights-v1`) and its per-run cap. The schedule candidates now carry
  each topic's opportunity score and the weights for Phase 06. Discovery (`find_content_topics_flow`) untouched.

**Rollback.** Revert the pull request. Stored `validation` keys are ignored by older code; no schema change.
