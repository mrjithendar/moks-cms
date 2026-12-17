## D-356 Self-maintaining technical content (Phase 13, 2026-12-16)

- **Why.** Published technical articles go stale without anyone noticing: a package moves a major version, a
  Kubernetes API is removed, a documentation page moves, a GitHub project releases, a command's output changes. The
  weekly lab re-verification (D-291) finds commands that now fail, but nothing tied an article to what it depends on,
  noticed upstream changes, or proposed a fix. Phase 13 asks for that, without ever changing a live article silently.
- **What it reuses.** The weekly re-verification and its claim/report callbacks (D-291), the golden-output policy
  (D-299: accepted outputs stay the expectation), session recipes (D-301), the release registries
  (`release-versions.ts`), the broken link check (`seo_link_checks`), the GitHub release sources (`news_items`), the
  ML decay signals (`seo_ml_decay_signals`), the optimize-draft machinery (`reserveDraft`, `validateChangeSet`,
  `applyChanges`) and the review page and `approveDraft`. No new review path, no new crew, no model call.
- **Dependency inventory.** `src/lib/editorial/dependencies.ts` (pure) reads a published article's text and verified
  commands: technologies and pinned versions (`pip install x==1.2`, `npm i x@1.2`, images, Helm charts), documentation
  links, commands, Kubernetes `apiVersion`s. Stored in `seo_content_dependencies` (migration 0105), rebuilt when the
  post's version changes.
- **Signals and statuses.** `src/lib/editorial/maintenance.ts` `signalsFor` (pure) turns the inventory and the
  readings into signals: version behind (major or minor; a patch is not relevant), deprecated or removed API, obsolete
  config (with a mechanical replacement, e.g. `docker-compose` → `docker compose`), missing best practice, broken
  reference, moved documentation, new GitHub release, failed command, changed output, verification due, search decline.
  `statusOf` gives one status by precedence: Awaiting approval, Correction proposed, Broken example, Documentation
  changed, Potentially outdated, Refresh recommended, Verification due, Current. Kept in `seo_post_maintenance` with the
  signals, tested versions and last verification.
- **When a dependency changes.** `refreshReleases` asks the registries (at most 40 lookups a run, each kept 20 hours)
  and records `dependency_changed` with its relevance for each affected post. `scanPost` then: requests a lab
  re-verification of the post (isolated lab, as D-291); proposes a correction when a mechanical fix exists
  (`proposeCorrection`: one code-block change per block, fingerprinted); validates it with the optimize validator; runs
  the corrected commands in the lab first (state `testing`, the claim hands out the corrected commands with no golden
  expectation); a failing run marks it `failed`; a passing run (the regression check) submits it as an optimize draft
  with trigger `maintenance` → status Awaiting approval. Approval publishes through `approveDraft` with the base
  version; the applied substitutions are kept (`applied_fixes`) so later re-verifications run the corrected commands.
- **Never silently overwrite; keep human edits.** Nothing writes to a post except the editor's approval. A correction
  whose base version changed (someone edited the post) is discarded unless its draft is already open for review; a
  rejected correction's fingerprint is kept and not proposed again.
- **Where it shows.** Post editor and Calendar Details: Content maintenance (status, reasons with sources, tested
  versions, the correction and its review link, Check now). Calendar Needs attention lists posts that need a person.
  Readers see "Commands verified <date> (tested with …)".
- **Schedule.** SEO job type `content_maintenance`, daily after 05:00 UTC, run in crewai mode as
  `content_maintenance_flow` (a D-170 job flow: the flow asks the web app to run the job, no model). Check now:
  `POST /api/admin/posts/{id}/maintenance` (admin, rate limited, audited `post.maintenance_check`).
- **Audit.** `seo_post_maintenance_events`: minimal records (status changed, dependency changed, correction proposed,
  tested, submitted, applied, discarded, verification run with counts only), kept 180 days.
- **Not done here.** The tracker's other Phase 13 items (consolidating the five RAG indexing paths; removing the dead
  news crew, Phase 01 rows 26 and 27) are left outstanding. Search decline and best-practice signals only recommend a
  refresh; no model writes a refresh.
- **Rollback.** Revert the code; `src/db/rollback/0105_content_maintenance.down.sql` drops the three tables. The
  migration is additive, so the old code runs on the new schema.
- **Later.** D-438: a tested correction waits while another draft is open and never fills another flow's draft. D-439: under the emergency control's Drain and Stop, Check now and the daily scan wait.
