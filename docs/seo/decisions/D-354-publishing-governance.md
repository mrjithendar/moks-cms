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
- **Not in this change (left open, recorded in the tracker).** Row 25 (optimization drafts still publish through
  `seo-intel/publish.ts`); sitemap inclusion, internal-link updates and promotion hand-off in the live check;
  rollback to an earlier revision as one governed action (today: restore a revision in the editor, which makes the
  approval stale, then approve and publish it).
