## D-201 Articles pushed from Git run their marked commands in the lab (2026-12-13, KAN-45)

- **Problem.** D-199 sends a pushed article through the calendar, but the lab check of marked commands
  (```bash verify="sandbox"```, `seo-agent/app/flows/lab_verify.py`) ran only inside draft_topic_flow. A Git article
  was written by its author, so its commands were never run: a broken command could reach Ready for review.
- **Decision.** `add_images_to_draft_flow` gets a first step, `lab`, before it plans images:
  - It asks `POST /editorial/calendar/{id}/git-lab/source` (`git-import.ts gitLabSourceCallback`). Only a `git_import`
    draft whose `document.lab.status` is `pending` gets its post body; anything else gets `{lab: false}` and the flow
    goes straight to the images, as before. The first run to ask takes the check (`lab.runId`).
  - It runs the same `_verify_in_lab` as draft_topic_flow (the same settings: off, nothing marked and no lab manager
    are reported, not failed) and sends `POST .../git-lab/report` with the flags, the body without the lab's fence
    attributes (with any terminal capture: `storeDraftMedia` accepts the `git_import` row) and the step detail.
  - The report's flags replace the last check's on the `git_import` row (`source: "lab"`), as `needs_fact_check`.
    An error is counted like a crew draft's: the content checks (pipeline, eligibility, a person's Schedule, the
    quality facts) and the editor's notes and Mark fixed (D-198) now read the latest `new_article` **or `git_import`**
    draft. The item stops at Validation failed until the author fixes the file and pushes again, or a person marks it
    fixed.
  - The body is saved only when nobody edited the post since the check began (`lab.version`); otherwise
    `bodyUpdated: false` and the post is left as it is.
  - The editorial tick waits before placing the images while the check is pending and a run started since the push is
    running (or, with no run, for `IMAGES_FLOW_GRACE_MS`). A run that ended without a report, or none in time, marks it
    `not_run` with a warning flag `lab_not_run`, and the item goes on.
  - Pushed again while still a draft: the lab flags go, the check is pending again and `add_images_to_draft_flow`
    starts again for the new version (idempotency key `git-images:<draft>:v<version>`); its images are kept.
- **Not changed.** draft_topic_flow's lab check. No migration: the state is in `seo_drafts.document.lab`, and the
  `git_import` row now has `thread_id = id` so the agent may store captures on it.
