## Flows, Crews and the Dashboard ask the database less (perf, D-323, 2026-12-15)

The owner asked to "Make cms faster". Flows showed 62 queries on the request-load page.

- `src/lib/crewai/catalog.ts`: `syncFromAgent` is one insert for all flows and one for all crews; `listCatalog` runs
  its page and facet queries at the same time, and the facets skip the run statistics unless a run filter is set.
- `src/lib/crewai/catalogue.ts`: the agent catalogue memo and the synced mark are on `globalThis`, shared by every
  admin page of the process instead of one copy per page bundle.
- `src/lib/dashboard.ts`: the admin-only queries start with the counts (one wait, not two).
- `src/lib/seo-intel/drafts.ts`: `reviewQueue` leaves out `base_snapshot` (the whole article, per draft, unused there).
- Tests: `tests/admin-speed.test.ts`; the catalogue sync behaviour stays covered by `tests/crewai-catalog.test.ts`.
