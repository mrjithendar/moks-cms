## D-323 Flows, Crews and the Dashboard ask the database less (owner's request, 2026-12-15)

- **Why.** The owner asked to "Make cms faster". The request-load page showed Flows at 62 queries: each admin page is
  its own server bundle, so each had its own copy of the agent catalogue memo and of the "already synced" mark, and the
  first visit of each page on each pod wrote one row per flow (59 flows). The Crews page wrote one row per crew on every
  visit. The Dashboard waited for its counts, then for its admin facts, one after the other.
- **What.** `syncFromAgent` (lib/crewai/catalog.ts) adds every flow in one statement and every crew in another
  (`jsonb_to_recordset`), with the same rules as before (code flows only update crews and start; crews are only added).
  The agent catalogue memo and the synced mark (lib/crewai/catalogue.ts) live on `globalThis`, shared by every page of
  the process. The catalogue list runs its page and facet queries together, and the facets join the run statistics
  only for a run filter. The Dashboard (lib/dashboard.ts) starts its admin queries with its counts. The Review list
  (`reviewQueue`, lib/seo-intel/drafts.ts) no longer loads each draft's copy of the whole article (`base_snapshot`),
  which it never read.
- No migration, setting or deployment change.
