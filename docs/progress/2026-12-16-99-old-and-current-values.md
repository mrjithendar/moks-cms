## An old value is never support, and before and after are two states (D-380 follow-up, KAN-175 Case 2, 2026-12-16)

- From the independent review (Case 2, historical against current configuration): "The server timeout was 30 seconds
  before the update. The server timeout is now 60 seconds." must not support "The server timeout is 30 seconds".
- Built on KAN-164's association round 2 (#728), which ties each figure to a change facet (previous or current).
  With it, the old value stated as the current one is contradicted and the current value supports, in TypeScript and
  Python alike. Two gaps were left and are fixed here, the same in `quantities.ts`/`quantities.py` and
  `polarity.ts`/`research_evidence.py`:
  - a change event with a version ("since the 2.0 release", "before the v3 upgrade") now marks the figure as
    previous or current, so "used to be 30 seconds, but it is 60 seconds since the 2.0 release" contradicts a claim of
    30 seconds instead of asking for review;
  - "before" in one clause and "after" in another, each with a figure of the same kind, are two states, not the claim
    read the other way round: "Query latency dropped from 120 ms to 45 ms after the migration" is supported by "Before
    the migration, query latency was 120 ms; after the migration it is 45 ms" instead of contradicted. Without figures,
    before against after is still an order contradiction.
- A claim of the old value corroborates no source (the research check reads it as contradicted, so its sources are
  in conflict and support nothing); the current value corroborates the pages that state it.
- Regression cases contradiction-27 to 31 (27 and 30 failed before), unit tests in `tests/quality-claims.test.ts`,
  `seo-agent/tests/test_quantities.py` and `test_source_conflicts.py`. Every existing case keeps its verdict; KAN-176's
  association cases (#722) all pass with this change, in the web app and in the Python parity test.
- No migration, setting or model call. Rollback: revert.
