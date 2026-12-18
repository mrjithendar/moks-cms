## D-354 Publishing governance (Phase 12, 2026-12-16)

- **Why.** The owner's Phase 12 asked for one publishing policy over every way a post goes live, revision-specific
  approval, immutable publication audit records, material changes invalidating approvals, post-publication checks that
  can be retried without republishing, and no automatic publishing of unreviewed content during migration. The Phase 01
  backlog left three items to this phase: G-SEC-1 (row 2, P0: a `posts:draft` API key could create a Git item that
  scheduled itself), row 24 (G-QC-4: a queued publish request published whatever text existed when it ran) and row 25
  (one publication system for calendar and optimization drafts).
- **Already in place (reused, not rebuilt).** `publicationEligibility()` (D-181: the seven requirements with wait /
  hold / refuse) used by every path; approvals bound to `editorial_content_hash` (migration 0078), so any change
  readers see makes an approval stale; the D-340 publishing transactions (`calendarPublishGate.check`, `publishClaimed`)
  that lock the calendar row and check the approval inside the transaction; one published attempt per post (unique
  indexes on `seo_publications`); after-publish work recorded and retried by `publicationSweep` without publishing
  again (D-340); the live check (HTTP 200, canonical, indexable, title, meta description, og:title, JSON-LD) with its
  retries; Cancel publication, Retry, Unpublish (D-295) and the editor's revision history.
- **What changed.**
  1. *G-SEC-1* (`src/lib/editorial/governance.ts`, `git-import.ts`, `post-files.ts`, `eligibility.ts`,
     `publication.ts`, `pipeline.ts`). A Git push records `brief.git_publish_rights`: true only for an admin's key or
     session with `posts:write` (`pushHasPublishRights`). Every place that skipped the approval for Git items
     (requirement 5, both publishing transactions, the pipeline's validation and scheduling) now asks
     `gitSelfApproved()` / `GIT_SELF_APPROVED_SQL`. Without the right, the item is checked as before and then waits in
     Ready for review and follows the publishing policy. Each push sets the flag again, so a later draft-only push
     takes the exemption away.
  2. *Requests bound to the text* (row 24). `editorial_text_hash(post)` is `editorial_content_hash` without the cover,
     the social image and the inline image lines. A request stores it (`publish_request_text_hash`); the tick withdraws
     the request when the text changed ("ask again to publish this version"), and the publishing transaction compares
     it once more with the row locked (409 `request_text_changed`). Images that finish while it waits do not withdraw
     it. A request is no longer taken while the article is still being written (there is no text to approve yet); a
     request from before this change (no hash) behaves as before.
  3. *Append-only audit* (`seo_publication_audit`, migration 0104). One row per governance event with the post version
     and content hash at that moment: `approved` (one statement with the approval, `recordApproval`), `published`
     (inside both publishing transactions: no publication without its record), `approval_cleared`,
     `publish_requested`, `publish_request_withdrawn`, `publication_cancelled`, `publish_refused` (refused inside the
     transaction), `verified`, `verification_failed`, `follow_up_done` (once per attempt), `follow_up_failed`,
     `unpublished`. A trigger refuses DELETE, TRUNCATE and every UPDATE except a personal-data erasure replacing who
     acted (actor, actor_id, an address in the detail) with "erased user"; no foreign keys, so history outlives a deleted item;
     backups restore it as `append`. The general `audit_log` entries stay as they were.
  4. *Governance status* (`governanceStatus`). The ten statuses (Draft, Awaiting review, Changes requested, Approved,
     Scheduled, Publishing, Published, Failed, Withdrawn, Archived) are derived from the stored lifecycle; no new state
     column, so the existing state machine stays the source of truth. `GET /api/admin/editorial/items/{id}/publication`
     returns `governance: {status, label, audit}`; `?audit=1&before=&limit=` pages the records (admins only).
- **Migration 0104 and existing data.** Additive. Existing Git items get `git_publish_rights` true only when the audit
  log shows their last push was made with a key of an admin whose matching keys all have `posts:write`; every other
  existing Git item gets false and now needs one approval. Scheduled ones wait at their time instead of publishing
  (nothing is published, scheduled or unscheduled by the migration). Pending requests get the text as it is now.
  Rollback: `src/db/rollback/0104_publishing_governance.down.sql` (export the audit table first if it is needed).
- **Citations and Lab evidence.** Phase 11's critical blockers (D-355: a claim without evidence, an invented citation,
  failed Lab output) hold an item in `publicationEligibility`, so every path above refuses them; nothing new here.
- **Optimization drafts and corrections (follow-up, migration 0107).** Row 25: changes to a live post (optimization
  drafts, the links drafts made by rules, Phase 13's maintenance corrections, the v3 approve-and-publish path) now
  leave the same records. `seo_publication_audit` gains `draft_id`; a record names a calendar item, or a draft and its
  post. `approved` is written when a person approves (at scheduling time for a scheduled draft), `published` and
  `rolled_back` inside the `updatePost` transaction through its new `inTransaction` hook (no change without its
  record), `verified` / `verification_failed` from the after-publish check. Each record carries the live version and
  content hash and `source` (the draft's trigger, so a correction reads `maintenance`). Approving and rolling back a
  draft now take a person: an API key or the automation account is refused (AI never approves its own content);
  the links drafts published by rules are recorded with `automatic: true`. `created_at` uses `clock_timestamp()` so
  records from one transaction keep their order. The trigger is now stricter: an erasure may only set `actor` to
  "erased user", clear `actor_id` together with it, and replace email addresses in `detail`; nothing else may change.
  Rollback: `src/db/rollback/0107_publication_audit_drafts.down.sql`. It first copies the draft and `rolled_back`
  records to `seo_publication_audit_0107_archive` and keeps that table, then removes them from the live table (drop
  the archive when it is no longer needed; erase personal data in it by hand until then).
- **Queued requests and images (intended).** A queued publish request approves the text; images that finish while it
  waits do not withdraw it and publish with it (D-192: a missing image is a wait that clears itself, and the live
  check confirms the published page). A text change still withdraws it.
- **Checks after publication (follow-up, no migration).** The live check of a calendar publication
  (`verifyPublication`) adds five checks from `src/lib/editorial/after-publish-checks.ts`, stored with the others on
  `seo_publications.verification` and shown in the publication panel when one fails:
  `revision` (the post is still published; the version the attempt published is the live one, or the post was edited
  since, which is reported, not failed), `follow_up` (caches, CDN purge, article index and search engine submission
  finished: `after_publish_at`; while it has not, the check fails and `publicationSweep` retries the follow-up without
  publishing again, D-340), `sitemap` (the path is listed by `sitemapEntries`, the source of `/sitemap.xml`; a post
  that both sitemaps leave out on purpose by the same rule (noindex, canonical elsewhere, redirected or gone, or a
  publication time still ahead) passes with the reason, and fails only if it is listed anyway), `internal_links` (the
  links inside `<article>` to `/blog`, `/news` or `/projects` articles all lead to published posts or to a redirect;
  the count of the weekly internal linking run's suggestions to the post is reported; links from other articles are
  suggested by that run and applied by a person, so nothing is changed here) and `promotion` (reported, never failed:
  promotion off, not eligible, opportunities already scored, or picked up by the next promotion run; nothing is
  posted). A failed check follows the existing retries and the final alert; the post stays published and a person
  decides. "Check again" re-runs all of them without publishing again.
- **Rollback of a calendar post (follow-up, no migration).** One governed action: Pipeline → Publication → "Earlier
  published versions" → Roll back to this version (`POST …/publication {action: "rollback", version,
  expectedVersion, reason}`, `rollbackToVersion`). Allowed only to an admin signed in as themselves (API keys, the
  automation and flows are refused), with a reason, on a published post, from the version the person saw (a newer
  save is refused), and only to a version this item published before (a `published` or `rolled_back` record, so a
  person once approved exactly that content hash) that still has its revision. The revision's content fields (all
  that `editorial_content_hash` covers except the URL) are restored through `updatePost`: a new version, history kept,
  the URL never moved (a version with another URL is refused; the editor's history can restore it, and it then needs
  an approval). Inside that transaction the restored content hash must equal the published one, the person's approval
  of it is recorded ("Rollback to version N: reason") and a `rolled_back` record is appended; a mismatch changes
  nothing. Nothing is published again (no new attempt): the post stays live with the restored content, the follow-up
  (caches, search engines) runs as for any live edit, and the live check runs again. Two rollbacks at once: one wins,
  the other is refused because the post changed. Quality checks are not run again: the restored content is the one
  that passed them and was approved.
- **Resilience tests (follow-up, tests only).** `tests/editorial-publication.test.ts` "Phase 12 resilience" holds
  these rules under the spec's failure cases: a post is never published before its instant (stored in UTC; local
  times, including daylight-saving gaps and repeats, resolve to one instant through `publishAtOf`); a moved time
  keeps the approval and publishes once; an unreachable live page or a failing follow-up is retried without
  publishing again; duplicate callbacks and a rollback sent twice take effect once; an interrupted rollback leaves
  nothing behind, and a pending live check is taken up by the sweep.
- **Order of the records (follow-up fix, no migration).** A record's `created_at` is the statement's clock time
  (`clock_timestamp()`), at least 1 µs after the newest record of the same item or post (`nextAuditTime`), not the
  column default `now()`. `now()` is the transaction's start, so an approval and the publication written in one
  transaction shared a time and the views (ordered by time, then id) could list the publication first. Records
  written before this keep their times.
- **Statuses and records in the Publication panel (follow-up, no migration).** Pipeline → Publication opens with
  "Publishing status:" and the item's governance status in words (one of the ten, as `governanceStatus` derives it;
  the server decides, the panel only draws it), and ends with "Publishing record": the newest 20 governance records,
  newest first, each with its time, the event in words (`AUDIT_EVENT_LABELS`), who acted, the post version and a
  reason when there is one. Both are read-only; the actions stay where they were. No tabs, sidebars or submenus.
