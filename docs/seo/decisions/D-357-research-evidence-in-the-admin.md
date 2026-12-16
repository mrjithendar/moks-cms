# D-357: Research evidence in the admin (Phase 07)

Date: 2026-12-16. Status: accepted.

## Context

Since D-347 each research brief stores, in `seo_editorial_research.details`, the evidence records a research run
checked: per claim and cited source, the excerpt of the retrieved text, whether it supports the claim, the source's tier
and version, and when it was retrieved; plus the research questions, audience and freshness warnings. Nothing in the
admin showed them: the Calendar row's Research part showed only the topic's sources, and the only reader was
`GET /api/admin/editorial/calendar/{id}/research`. Phase 07 asks for evidence a person can inspect, not only trust.

## Decision

- The Calendar row's details (Research part) show the item's latest research brief: status, when it ran, verified
  claims of all claims, audience, search intent, research questions, sources by priority tier, stale sources, version
  mismatches, mixed versions, contradictory evidence and unanswered questions; then the claims with their support
  status and evidence records (excerpt, source with tier and version, retrieval time, version mismatch, duplicate).
- The claims list has a filter (a select, no tabs) and is paged on the server:
  `GET /api/admin/editorial/calendar/{id}/research/evidence?filter=&limit=&offset=` (admins only, limit ≤ 50). The
  first page comes with the row (one extra query, only for the row a person opened).
- `src/lib/editorial/research-evidence.ts` builds both views as pure functions of a stored brief: no model call, no
  write. A brief stored before D-347 reads "Not assessed", never "Supported".
- Links are rendered only for http(s) addresses and site paths.

## Consequences

- No migration and no change to how briefs are stored or checked; rollback is reverting the change.
- The history list still omits `details` (D-347), so the admin reads one brief's records at a time.
- The source tiers and claim support values moved to `src/lib/editorial/research-vocabulary.ts`, a module with no server
  imports, so the client component can use them; `research-briefs.ts` re-exports both, so existing imports are unchanged.
  A test fails if the client side imports a value from `research-briefs.ts` or the database.
