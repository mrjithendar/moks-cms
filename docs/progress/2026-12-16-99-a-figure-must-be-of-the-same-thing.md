## A figure must be of the same thing to support a claim (D-377 follow-up, KAN-164, 2026-12-16)

- An independent review found three claims supported at high confidence by matching numbers alone: 8 GB of storage
  for 8 GB of memory, "16 GB of memory and 8 GB of storage" for 8 GB of memory, and a client timeout for a server
  timeout. Reproduced on master 979313d in the TypeScript and Python checkers.
- Each quantity now carries what it is a figure of: resource, client or server, source or destination, ingress or
  egress, request or limit, read or write, environment, version, minimum or maximum, average or percentile, period,
  old or new value, and the subject's words. The same number of something else is Unsupported (`quantity_context`,
  blocks a crew draft); another value of the same thing is Contradicted; a source that gives the figure for two
  things the claim does not tell apart needs a person. Research evidence gives contradicted with both figures.
- Files: `src/lib/editorial/quality/quantities.ts`, `claims.ts`, `seo-agent/app/quantities.py`,
  `research_evidence.py`, user guide, D-377. Tests: `tests/quality-claims.test.ts`,
  `seo-agent/tests/test_quantities.py`, 30 `associate` cases in `seo-agent/tests/fixtures/quantities.json`, 22 new
  regression dataset cases (numerical-16 to numerical-37, the three reported cases word for word).
- No migration, no new service or model call. Rollback: revert the pull request.
