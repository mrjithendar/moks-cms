## D-350 Intelligent editorial scheduling (Phase 06, 2026-12-16)

- **Why.** The owner's Phase 06 asked for reliable scheduling by priority, search opportunity, freshness, breaking-news
  urgency, publishing capacity, calendar occupancy, category diversity, duplicate prevention, the site's time zone and
  editorial resources; editorial strategies (evergreen, breaking news, technical tutorials, product announcements,
  content refresh, topic cluster completion); a reason for every topic scheduled or left waiting; the configurable
  per-run limit (default five) kept; and the mandatory test (seven valid topics, seven slots, a limit of five: five in
  the first run, the remaining two in the next one with nothing new found). No new scheduler. Phase 01 gap rows
  G-CFG-1 (the owner's limit enforced only by the agent) and G-CFG-2 ("all valid topics" starting every draft at once)
  belong here.
- **Already in place (verified, not new).** schedule_topic_flow (D-178) and its deterministic ranking (priority, SEO
  opportunity, freshness decay by half-life, trending, duplicate penalties); atomic claims with a 15-minute lease and
  `FOR UPDATE SKIP LOCKED`; one slot assignment at a time under an advisory lock; slots from the publishing settings
  (times, per day, per week, minimum gap) in the site's time zone, with calendar entries counted as taken; "spread
  categories" for slots; the calendar fingerprint `topic:<id>` (no duplicate entries); failures backed off (D-340);
  drafting started for each scheduled entry (D-179) and never undoing the schedule; the valid backlog reconsidered
  after every validation run and every hourly discovery run that left nothing to validate (Phase 5 trigger), and not
  after a disabled discovery run.
- **What changed.**
  1. *Editorial strategy* (`seo-agent/app/topic_ranking.py` `strategy_of`, fixed rules, first match): time-sensitive →
     breaking news; the validator found an article it overlaps → content refresh; a release, launch or deprecation →
     product announcement; a how-to or the validator's tutorial format → technical tutorial; shares a subject with the
     calendar or recent articles (similarity 0.3 to below the duplicate threshold) → topic cluster completion; else
     evergreen. It is named in the explanation, stored with the ranking (`factors.strategy`) and on the calendar
     entry's brief (`brief.strategy`). Breaking news keeps the earliest slot; the others keep the preparation lead.
  2. *Search opportunity*: the SEO opportunity factor also averages in the Phase 05 opportunity score (D-343) when a
     topic has one. Method `weights-v2`.
  3. *Category diversity*: with Spread categories on, the run's selection takes one topic per category first, then
     fills the limit best first (rank order kept). Off: unchanged.
  4. *Why a topic waits*: every topic not selected gets a sentence after its ranking (the run's limit reached, not
     selected), and one with no publication slot gets "Waiting: no publication slot…" on the web side.
  5. *The owner's per-run limit on the web side* (G-CFG-1): the commit counts the calendar entries the run already made
     (`brief.topic.runId`) and claims at most the rest of the limit; topics over it are skipped with the reason. "All
     valid topics" keeps no limit.
  6. *Drafting guard* (G-CFG-2): one run starts at most five drafts at once; later entries of an "all valid topics"
     run are handed to the editorial tick (`writingDeferred`, one replica, 20 a round), or wait for their preparation
     time when that has not come.
- **Not changed.** The code default of five and the live setting (1 a run, the owner's); the topic finder stays off
  (the owner's choice), so in production the backlog is reconsidered after validation runs and manual runs only;
  news topics go through the same validation, ranking and limit (the owner's choice, built in Phase 05). No migration.
- **Rollback.** Revert the pull request. No schema change; `factors.strategy` and `brief.strategy` are extra JSON keys
  nothing else reads.
