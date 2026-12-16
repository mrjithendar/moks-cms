## A figure is tied to its entity, role, metric, scope and time (D-377 second follow-up, KAN-164, 2026-12-16)

- The second independent review found four claims supported at high confidence by an equal figure of something else:
  the worker's memory for the API's, the replica's for the primary's, the error rate for the latency, and an old
  timeout for the current one. Reproduced on master 74b7378 in both checkers.
- The association from #716 now also reads component, role, metric and scope, "before" and "after" an event, a
  past-tense figure beside a current one, named products and determiner nouns, and a newer major version (Outdated).
  Python's paraphrase support needs the figure tied to the claim's own words, matching TypeScript. D11 guards: figures
  tied to other words go to review, and a sentence is read with its neighbours when it names its subject only there.
- Files: `src/lib/editorial/quality/quantities.ts`, `claims.ts`, `polarity.ts`, `intent.ts`,
  `seo-agent/app/quantities.py`, `research_evidence.py`, user guide, D-377. Tests: `tests/quality-claims.test.ts`,
  `seo-agent/tests/test_quantities.py`; KAN-176's 39 association cases (#722) pass in both languages.
- No migration, no new service or model call. Rollback: revert the pull request.
