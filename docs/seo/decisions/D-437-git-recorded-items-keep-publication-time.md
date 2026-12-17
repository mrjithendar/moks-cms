## D-437 Git articles recorded at Published keep the post's publication time (review of D-373, 2026-12-17)

- **Why.** A review of D-373 found two side effects of recording 90 published articles on 2026-12-16. Each item's
  `pipeline_at` and its `published` event were set to the moment it was recorded, so the editorial overview's
  "Articles published" counted 90 publications that day, and the Pipeline (which lists items published in the last 14
  days) showed all 90 as recently published. A third gap: a published post changed from its file with `updateLive`
  (the site's normal push of a changed file) was not recorded as a Git article.
- **What changed.**
  - `recordPublishedGitItem` sets `pipeline_at` and the `published` event's `at` to the post's `published_at`.
  - `pushPostFile` records a published post after a live update from its file, like the `exists`, `skipped` and
    `unchanged` answers already did.
  - Migration `0140_git_recorded_dates.sql` moves the items D-373 recorded (`brief.git_recorded = published_push`) and
    their `published` event to the post's publication time, keeping the old time in `brief.recorded_at` and
    `detail.recorded_at`. It is idempotent and touches no other row.
- **Left as it is.** A retagged item (an existing item now marked `git`) keeps its one event at the time it was
  retagged; it is one row and its time is true.
- **Rollback.** Revert the pull request and run `src/db/rollback/0140_git_recorded_dates.down.sql`, which restores
  the recorded times from `recorded_at`.
