## D-366 Every draft from the site's repository is in the calendar with source git (owner's request, 2026-12-16)

- **Why.** The owner filtered the Calendar by Source = GitHub and saw two items, while many more articles came from the
  site's repository. The filter was right: only three calendar items had source `git` (two lab articles and one dropped
  test). A read-only check of production on 2026-12-16 found 35 drafts whose files are in jithendar.com's `content/`
  and that had no calendar item at all, so no filter could show them. Three paths made such drafts:
  1. the content sync at server start (`bundled-posts.ts` `syncBundledPosts`) turns a new `content/*.mdx` file into a
     plain draft and never touched the calendar (23 drafts created 2026-12-13 03:00 UTC, and older ones);
  2. pushes from before D-199 (KAN-45) made plain drafts;
  3. a push that *updates* such a draft (`post-files.ts` `pushPostFile`) only reached the calendar through an existing
     Git item (`gitItemOf`), so it never added one: the nine shortlist articles pushed again on 2026-12-16 stayed out.
  `enterCalendar` failing on a new push was also only a warning, with nothing to bring the draft in later.
- **What changed.**
  1. *A push updates the calendar too.* When a push changes a draft or post in review that has no calendar item, or
     whose Git item is parked (below), the draft enters the calendar like a new push (`enterCalendar`: images, lab
     check, quality check, with the push's publish rights). A push that changes nothing adds nothing, and a draft that
     belongs to another calendar item (a crew draft exported to the repository) keeps that item and is only updated.
  2. *The content sync parks its drafts.* Each draft it creates gets a parked Git item (`git-import.ts` `parkGitItem`).
  3. *Parked.* A parked item has source `git`, the post linked, status `in_review`, pipeline state `calendar_created`
     with no date (the list shows "No date yet"), the note "From Git, not prepared yet …", the topic counted as
     validated like a push, `git_publish_rights` false and `brief.git_parked` saying why (`content_sync`,
     `migration_0108`). Nothing is spent on it: `startDueDrafts` drafts no item whose post is already written,
     `calendar-leftovers.ts` never returns a Git item to Topics, `advanceReady` moves only drafted items, and no flow is
     started. Its post stays listed in Posts (it is not being prepared).
  4. *Add images and check.* On a parked item the Calendar shows the button, which runs the new-push path
     (`POST /api/admin/seo/calendar/{id}/git-prepare`, `prepareParkedGitItem`, audit `calendar.git_prepare`) without
     publish rights, so a person approves it once its checks pass. It asks first, since it uses the AI models.
  5. *Backfill.* Migration `0108_git_drafts_in_calendar.sql` parks every draft or post in review, not in the trash, whose
     file is in the content ledger (`bundled_import`: every `content/{blog,news,projects}/<slug>.mdx` the server found)
     and that belongs to no live calendar item. Each item gets one history event (actor `git`, `detail.evidence`
     `bundled_import`, `detail.migration`). Running it again adds nothing (fingerprint `git:<collection>/<slug>`).
     Published Git articles are not added: published posts outside the calendar never were in it, and the owner did
     not ask for them.
- **Not done.** No images or checks were started for the backfilled drafts: that uses the LiteLLM budget, which was
  near its limit, and is the owner's call (per item, Add images and check; or push the file again).
  `/blog/llmops-mlops-a-practical-guide-for-ml-platform-engineers-tq8j` is a published calendar article with source
  `editorial` whose file is also in the repository; its random slug suffix suggests the calendar made it and it was
  exported to Git, so it keeps its source.
- **Rollback.** Revert the pull request, then run `src/db/rollback/0108_git_drafts_in_calendar.down.sql`: it deletes the
  items the migration added that are still parked, their history and the topics linked to them. The posts are never
  touched. An item someone prepared since is kept (the file lists the query to see them first).
