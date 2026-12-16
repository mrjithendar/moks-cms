## D-358 SERP features beyond the AI Overview, and the editorial action for each (Phase 14, 2026-12-16)

- **Why.** Phase 14 asks for SERP features beside rank tracking, each tied to an editorial action, without new spend.
- **Already in place.** The weekly rank job (`serp_ranks`) has stored the results page's `item_types` on
  `seo_serp_ranks` since migration 0030, but only the AI Overview flag was read. No extra DataForSEO request is made
  here: the features come from the same paid rank check.
- **Root cause.** The stored `item_types` were never shown or acted on, and the page did not record which features
  linked to this site, so "a featured snippet exists" and "our page holds it" looked the same.
- **What changed.**
  1. *Migration 0106* (rollback `src/db/rollback/0106_serp_owned_features.down.sql`):
     `seo_serp_ranks.owned_features jsonb not null default '[]'`. Existing rows read as owning none until their next
     weekly check. No row is rewritten.
  2. `src/lib/seo-intel/serp-features.ts` (pure): names the known features (featured snippet, people also ask,
     videos, short videos, images, top stories, discussions and forums, knowledge graph, local pack, answer box,
     X posts, related searches), finds which link to the site (the item's own domain, its nested items and expanded
     elements; subdomains count), and maps each feature another site holds to an action:
     - featured snippet held elsewhere while the site ranks 1–10: improve the article (a direct answer near the top);
     - people also ask: improve the article (answer those questions);
     - videos, short videos, discussions and forums: review the search intent (the page may want a different format).
     A feature the site already holds, or a featured snippet while the site ranks below page one, gets no action.
  3. `runSerpRanks` writes `owned_features`; `serpHistory` returns `features` and `owned` with the latest check.
  4. Tracked keywords shows the features (green when the site holds one) and the suggested action with its reason.
     The actions are suggestions; nothing is changed automatically.
  5. Research briefs carry the features and which link here; the drafting agent's search context lists them.
- **Not done.** Feature history over time and per-feature click share (no source without new spend).
- **Rollback.** Revert the code, then run the rollback script. Only which features linked here is lost.
