## D-218 Content calendar review fixes (2026-12-13, KAN-104)

- **Problem.** A review of the content calendar (KAN-104) found places where Calendar, Topics and the review queue
  disagreed with each other or with the data:
  1. Deleting a published calendar item: the next read of the calendar (`syncPublished`) set it back to published,
     with no history step, because it matched any status but published.
  2. Article drafts still waiting for review, or failed, after their post was published another way (the editor, the
     publishing policy) stayed in the review queue: on 2026-12-13 the vLLM article's draft (since 12-04) and the CI/CD
     tools article's failed draft.
  3. The review queue and its badges (admin bar, admin shell, SEO overview) counted drafts of posts in the trash
     (the badge showed 61, one of them trashed).
  4. A scheduled topic whose calendar item was deleted ("Removed") could only be deleted: Restore needed status
     rejected or routed, and discovery kept merging new sightings into it.
  5. Bulk actions on the Calendar sent every request at once; more than 30 deletes a minute came back 429 and the
     message still said "Updated N item(s)".
  6. Topics' "First seen" filter used UTC days; the rest of the calendar uses the editorial time zone.
- **Decision.**
  1. `syncPublished` leaves dropped items alone.
  2. It also closes, as `superseded` with a reason, an item's `new_article` drafts in `ready_for_review` or
     `generation_failed` once its post is published, when the post was published after the draft was made. A draft made
     after publication (Improve on a live article) is a revision and stays.
  3. The open review queue and every ready/failed/scheduled count join the post and leave out trashed posts.
  4. Restore also takes a scheduled topic whose item is gone (dropped, cancelled or missing): status new, validation
     new, calendar link and planned slot cleared, so the flows validate and plan it again. Topics offers Restore on
     Removed topics.
  5. Calendar bulk actions go one at a time; on a 429 the rest are reported as not done.
  6. `firstSeenDay` is the editorial time zone's day.
- **Not changed (owner decisions, in KAN-104):** what happens to an item whose post is trashed or unscheduled in the
  editor (its pipeline state stays); overdue alerts; held undated items after a pause; a reschedule that fails to move
  the post; one label for an empty brief source across Calendar, Results, metrics and reports; Topics' "Ready to review"
  including Validation failed.
