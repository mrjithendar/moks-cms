## Phase 04: topic discovery run ledger, provider-aware Run now, new versions as new topics (2026-12-15)

Why about 24 hourly discovery runs a day put only one or two topics on the calendar, from production run records, and
the changes that follow from it. Findings, evidence versus inference, owner decisions and rollback:
[docs/engineering/topic-discovery-yield.md](../engineering/topic-discovery-yield.md).

What changed:

- Every `find_content_topics_flow` execution records a `ledger` (sources enabled, due, asked and skipped with
  reasons, provider cost reported per source, failure reasons, content-source counters, unaccounted candidates), sent
  with `/finish` and kept in the run result, also for runs with nothing due. Calendar → Discovery adds one sentence
  from it to each run's explanation.
- Run now skips a source whose provider asked it to wait (rate limit, quota, budget) until its back-off ends.
- A new technology version is a new topic in the flow's semantic merge, its merge into open topics, and the web app's
  near-duplicate title check. No threshold was lowered.
- A rate-limited `401`/`403` for robots.txt is a temporary refusal, like `429`, instead of "allow". News ingest counts
  robots-refused feeds (`sources_robots_blocked`).
- User guide (Editorial calendar flows, Topic discovery funnel) updated.

Files: `seo-agent/app/flows/find_content_topics.py`, `seo-agent/app/news/desk.py`,
`src/lib/editorial/discovery.ts`, `src/lib/editorial/discovery-ledger.ts` (new),
`src/lib/editorial/discovery-activity.ts`, `src/lib/editorial/discovery-activity-policy.ts`,
`src/lib/seo-intel/editorial.ts`, `src/lib/news/callbacks.ts`, `src/lib/news/starter-sources.ts` (comment),
`src/lib/user-guide.ts`, tests in `seo-agent/tests/` and `tests/`.

Commands and results: see the pull request (ruff, mypy, pytest, lint, typecheck, vitest, build).

Open issues: GitHub release sources, X searches, DataForSEO seeds and the scheduling cap are owner decisions (see the
engineering note). Forced feed refresh and discovery cursors were fixed in Phase 02 (#574).

Manual steps: none. No migration, no setting changed.
