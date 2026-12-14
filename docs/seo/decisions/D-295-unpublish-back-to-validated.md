## D-295 An article unpublished in the post editor goes back to Validated (KAN-128, 2026-12-14)

- **Context.** `updatePost` ran the calendar gate only when a post went live. A calendar post unpublished in the editor
  kept its item at status, pipeline state and publication `published` (`isPublished` in `lib/editorial/lifecycle.ts`
  is true when either the calendar status or the pipeline state is published), so Calendar and Topics showed it as
  published, Results and the outcome metrics counted it, and nothing asked anyone to publish it again. Live: calendar
  item 3985513c ("systemd Services and Timers"), unpublished 2026-12-14 03:39Z.
- **Owner decision (2026-12-14): option A.** Unpublishing does what Cancel publication does.
- **How.** `updatePost`: a save from `published` to a status readers do not see calls `afterPostUnpublished`
  (`lib/editorial/publication.ts`). The item goes to `content_validated` with the note "Unpublished by X in the post
  editor. Approve or schedule it again to publish it", status `in_review`, `published_at` cleared, the publication
  cancelled (`publication_cancelled_*`, which a new approval or Schedule clears), the publish request and attempts
  reset; audit `seo.calendar.unpublished`. Lifecycle: topic completed → in progress and publication published →
  cancelled are now allowed transitions (the only moves out of those ends).
- **Publishing again.** The attempts that published it stay, marked `error_type = 'unpublished'`: the eligibility
  check's "already published" and the live-check sweep skip them, and the one-published-row-per-post index
  (`seo_publications_one_published`) now covers only rows not so marked, so the post can publish again.
- **Results.** Results (`feedbackSummary`) and the outcome metrics (`OUTCOME_LIVE`) count only items whose post is
  published. The `seo_topic_outcomes` row stays, so a republished article comes back with its first publication date.
- **Migration 0095.** Adds `unpublished` to the `error_type` check, rebuilds the index, and applies the new state to
  item 3985513c while its post is still unpublished (topic back to in progress, so the editorial tick re-derives the
  other fields). Rollback: `src/db/rollback/0095_unpublished_back_to_validated.down.sql`.
