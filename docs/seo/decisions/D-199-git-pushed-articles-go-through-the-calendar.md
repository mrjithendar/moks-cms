## D-199 Articles pushed from Git go through the editorial calendar before they are drafts (2026-12-13, KAN-45)

- **Problem.** jithendar.com's `content` workflow sends every new article file to `PUT /api/v1/posts/by-path`, and
  `pushPostFile` saved it straight away as a draft in Admin → Posts. The only check was that the MDX rendered: no
  images were added and no fact check, rule check or image audit ran, unlike the calendar's own drafts.
- **Decision (owner, KAN-45).** Until it has been checked and has its images, a pushed article lives in the editorial
  calendar with source **git**; only then is it listed in Posts (`lib/editorial/git-import.ts`).
  - A new file creates a calendar item (`brief.source = "git"`, fingerprint `git:<collection>/<slug>`) linked to its
    post, at **Drafted, images pending** (`article_drafted`): nothing is researched or written, the text is the
    author's. A `seo_drafts` row of kind `git_import` (status `superseded`, so no queue shows it) carries the images.
  - `add_images_to_draft_flow` starts at once (the tick plans the images itself if it does not, as for other drafts).
    Images are only added where the article has none: the cover when the file has no `featuredImage`, the owner's
    diagrams and illustrations in sections without an image (draft-images.ts `planImages`). An image the author pushed
    is recorded as it is and never replaced; if the image audit fails it, that is a finding for the author.
  - The **quality check always runs** for a Git item (fact check, rules, Visual Auditor), even while the quality gate is
    off for the calendar's own drafts (`pipeline.ts`, `quality/gate.ts` `required`, `quality/approve.ts`). A person
    approves it in **Ready for review**; a failure is **Validation failed** with the reasons, fixed like any other item.
  - The topic counts as validated (`validation_override_reason` "source: git"): the author chose it.
  - `schedule_origin = 'person'`: automation never schedules or publishes it, whatever the publishing policy.
  - Admin → Posts (and `listPosts`, `postCounts`) leaves out a Git article while it is in `article_drafted`,
    `images_generated`, `image_generation_failed` or `validation_failed`, and says how many are being prepared, with a
    link to the editorial pipeline. The calendar's Source filter has **Pushed from Git**; the pipeline page marks them.
  - **Pushed again** while still a draft: the same item is updated. The cover stays when the file has none, the
    diagrams and illustrations made for it are put back at the end of their sections, and the item goes back to
    Drafted, images pending to be checked again. A published or scheduled post is still left alone (or updated with
    `live=1`), as before.
  - The answer of `PUT /api/v1/posts/by-path` has `calendar: {id, state, admin}` for a Git item.
- **Not changed.** A draft pushed before this release has no calendar item and stays a plain draft. No migration: the
  calendar already had a source (`brief.source`). If the calendar item cannot be made, the post is saved as a plain
  draft and the answer carries a warning.
- **Follow-ups.** The lab check of marked commands (`lab_verify`) runs inside draft_topic_flow, so a Git article's
  marked commands are not run yet (KAN-45 follow-up, agent change). jithendar.com's `push-content.py` prints the
  calendar state.
