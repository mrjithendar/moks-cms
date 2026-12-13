## D-180 Article quality validation: one check run per post version, agent checks unverified until they report, a person approves (Phase 7, 2026-12-06)

- **Why.** The owner's Phase 7 brief: one shared validation service for content, SEO, images and workflow; a
  `visual_auditor_flow` on the Visual Auditor (cms-vision, image-seo + technical-diagram-review) that inspects the actual
  image files; the Editorial Quality Reviewer; mandatory failed or unverified checks block approval; human approval
  mandatory; manual correction and re-audit; no publishing in this phase.
- **One service, three sources.** `src/lib/editorial/quality/`: a fixed, versioned catalogue of checks (`checks.ts`,
  `quality-v1`), each with a category, mandatory or advisory, and its source: the web app's rules (pure functions over
  facts read from the database, `facts.ts`), the Visual Auditor or the Editorial Quality Reviewer. The agents only read
  and judge (D-175); deterministic code turns their output into check statuses on the web side, so the rules for
  "failed" and "unverified" live in one place and are tested on plain objects.
- **A check run is about one version.** `seo_quality_runs.content_hash` hashes the post's fields and every image it
  shows (src, alt, caption, credit, size). Results and approval are about that hash: an edit makes them stale
  (`qualityGate` status `stale`), approval of an earlier version never carries over, and the workflow check says so.
  A newer run of a post cancels its running one; a late result of a cancelled run, or from another flow run than the one
  the run started, is refused (409). Each flow's report is a D-184 step (`SeoFlow.once`), so a retried attempt of the
  same flow run gets the first stored answer back instead of that 409.
- **Unverified is the default, not passed.** A source that cannot start (agent off, kickoff refused), whose run ends
  without reporting (failed, cancelled, timed out, out of budget, lost: the worker tick asks the agent), or whose model
  failed, gets every one of its checks as unverified. A mandatory check with no result at all counts as unverified.
  Mandatory failed or unverified → `blocked`. The agent flows catch a budget refusal and report it rather than pausing:
  a check run must not wait on a budget a person may never raise; Check again starts a new one.
- **The actual files.** Run pods have no storage credentials or internet (D-114), so the web app serves each image as a
  downscaled JPEG (the media reviewer's size, `REVIEW_SIDE`), SVG and GIF rendered. Infographics are drawn by the site
  (D-141), so their stored image is the rendered preview the auditor sees; there is no page screenshot in this phase.
  One image per vision call, with its alt text, caption and the text of its section, so a failure costs one image's
  result, not the run's.
- **One new state, failures reuse `validation_failed`.** `ready_for_review` between `images_generated` and
  `content_validated`. Blocked runs reuse `validation_failed`, which the tick already re-checks after the post is saved:
  that is the manual correction → re-audit loop. An edit while waiting for review or after approval sends the item back
  to be checked, and so does an item that reached `content_validated` before the gate was switched on: with the gate
  on, nothing reaches the publishing policy without a person's approval. Approve (a person) records approver, time and note on the run, an event and an audit row, and moves
  the item to `content_validated`; the owner's publishing policy then applies unchanged.
- **Off by default.** New pipeline behaviour behind a setting (`editorial_quality.enabled`). The owner's Phase 8 choice
  (approval required at release) is a separate decision; turning this gate on is a one-click setting. With the gate off,
  items waiting for review go through the D-148 validation instead. The D-184 pause ("also stop writing and images")
  does not hold checks back: a check writes nothing on the post (it does call the vision and review models).
- **No preset limits.** Minimum image size, maximum file size and duplicate similarity are the owner's settings, empty
  = not checked (sizes still reported, the closest post still named). An upload with no credit or source is
  `image_attribution` unverified: the site cannot know its right to use it.
- **Not now.** Page screenshots of the rendered article; applying a suggested alt text (a person does it in the media
  library); publishing (Phase 8 reads `qualityGate`).
