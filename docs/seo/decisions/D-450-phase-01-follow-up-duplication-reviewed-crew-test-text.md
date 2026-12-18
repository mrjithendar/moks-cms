## D-450 Phase 01 follow-up, batch 3: the duplication findings reviewed, and the crew Test run text for a crew with nothing to replay (2026-12-18)

Follow-up of D-447 and D-449. Backlog rows 12, 14, 25, 31 and 33 of the Phase 01 audit
([editorial-gap-analysis.md](../../engineering/editorial-gap-analysis.md)). One small UI fix; the rest is reviewed and
kept, with the reasons below. No migration, setting, route or dependency.

- **Row 31, G-EV-5 (crew_test gaps): fixed what was wrong, kept the rest.**
  - The visual crew lists no flow its Test run can replay (`replay=()` in `seo-agent/app/crews/visual.py`), so its crew
    page showed "No finished run of  to replay yet" (an empty list joined). `noReplaySourceText`
    (`src/lib/crewai/format.ts`) now says the crew has no Test run, and the "that run cannot be replayed" note on the
    crew page no longer prints an empty list.
  - Kept: the visual crew stays without a Test run, because replaying it would call the image and video models and
    spend the image budget, which a test run must not do (it "saves nothing"). The news crew was retired (D-365), so
    there is nothing to replay for it.
- **Row 12, G-DUP-8 and G-DUP-9 (reviewed, kept).**
  - `/api/admin/seo/calendar/*` (list, item, brief, date, draft, git-prepare, improve, resume, schedule, sections,
    status) and `/api/admin/editorial/*` (decision, publication, retry images, images, research) expose different
    actions: no action exists in both trees. Moving the older tree under the newer prefix would change about ten
    callers for no change in behaviour, so the two prefixes stay.
  - The Calendar menu item is owned by D-448 (Editorial's sub-items back, the owner's change), which supersedes the
    "one menu item" part of this row.
  - The redirect-only pages keep old links and bookmarks working; kept. `listTopics` now has real callers (news and
    service pages, practice); the `rag_reindex` `full` and `force` inputs are documented as changing nothing and kept
    for callers that send them.
- **Row 14, G-DUP-2 and G-DUP-7 (reviewed, kept).**
  - Discovery's news step and a news job both call the same `nd.ingest`. A source is fetched only when its own
    `fetch_interval_minutes` has passed (`fetch_sources`, `seo-agent/app/news/desk.py`), and ingests take turns through
    the `news_ingest` lock (`seo-agent/app/flows/news.py`). So two triggers never fetch a source twice within its
    interval or cluster the same items twice. Discovery is off in production (owner's choice, 2026-12-15).
  - `news_runs` keeps the news desk's counters per ingest or job; `seo_flow_runs` is the run ledger every flow uses.
    They record different things about one run and are kept.
  - Whether X discovery is configured or switched off is a setting, the owner's call.
- **Row 25, G-DUP-3 (reviewed, kept).** Calendar publishing (`src/lib/editorial/publication.ts`) already reuses the
  optimization path's live checks and alert (`verifyHtml`, `expectedStructured`, `loopbackFetcher` from
  `src/lib/seo-intel/publish.ts`, and `sendSeoAlert`). What remains separate is the two state machines, because they
  publish different things: a new article from a Calendar item, and a reviewed change to a live article. Merging them
  is a large change with no difference a reader would see.
- **Row 33 (not started here).** Moving jithendar.com specifics into site configuration is planned for a later phase
  (the backlog's owner column says "15 (plan), later phases"); this follow-up does not start it.

**Rollback.** Revert the squash commit. No data or schema to undo.
