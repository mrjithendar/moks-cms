## D-390 The writer's image requirements drive the image plan; reuse, site visual style, no image on a rejected-all review (KAN-174, 2026-12-16)

- **Why.** The writer (draft_topic_flow, D-346) lists the images an article needs (`image_requirements`: purpose,
  section, description, alt text), but the draft image planner never read them: diagrams and illustrations went to the
  sections the headings scored highest, whatever the writer asked. A second draft of the same article made its images
  again, at a second cost. Image prompts had no place for the site's own look. And when the image reviewer accepted
  none of the images, image_generation_flow kept the closest "safe" one with a note (G-QC-3), so a turned-down image
  could still reach a draft.
- **Requirements first** (`src/lib/editorial/image-requirements.ts`, `draft-images.ts planImages`). Pure and
  deterministic, no model decides: each requirement, in the writer's order, is
  - the cover (the first cover requirement, or a section-less illustration): its description leads the cover's prompt;
  - met by a media library image already in its section (a Lab capture, a person's upload), which is kept;
  - a new diagram (`technical_diagram`) or illustration (`supporting_illustration`) in its section, within the owner's
    numbers (Editorial Settings → Images), which stay a maximum. Requirements use them first; whatever is left goes to
    sections chosen from the headings as before (`chooseSections`, which now skips the sections requirements took);
  - not made, with the reason recorded: its section is no longer in the article (headings matched ignoring case,
    spaces, a trailing colon and code marks), a screenshot (never drawn by a model, D-348 and KAN-179: it needs a Lab
    capture or an upload), a second image for one section, a section with another visual (figure, video, embed), a
    number used up, a second cover, or an article from Git that brings its own images (D-228).
  Every requirement maps to a plan entry. One that is not made is a row with status `failed`, note
  "Not planned: <reason>", `generation.plan.unmet` and no job; Retry images skips it (a person can still press
  Regenerate on it where it has a section). Planned rows keep `generation.plan.source` (`requirement`, `heading`,
  `body`) and `generation.plan.requirement` (index, purpose, section, description), so retries and regenerations ask
  for the same image. The writer's description leads the request: the cover's summary, the diagram's focus
  (`<heading>: <description>`, at most 600 characters), the illustration's hint.
- **Reuse.** Before asking for a new diagram or illustration, the planner looks for an image an earlier draft of the
  same article put in a section with the same heading, of the same kind (diagram for diagram, illustration for
  illustration: the purpose), still in the media library with alt text and not already in this body (newest of at
  most 50 earlier rows). Two images with one fingerprint count once, and two plan entries never get the same image.
  A match is recorded as made (`status generated`, `generation.reusedFrom`, note "Reused from an earlier draft…",
  the diagram's source copied) and the next settle puts it in the section: no job, no cost. Images of other articles
  are never reused (that stays the duplicate check of D-348).
- **Site visual style.** `editorial_images.styleProfile` (Editorial Settings → Images → Site visual style, at most 300
  characters, empty for none). The cover and illustration prompts get "Site visual style: …" before the template's
  own style (`defaultPrompt`, `inlinePrompt`). Diagrams are drawn by the site from their labels and take no style.
  The style is part of the article words the fake-evidence rules check (KAN-179). A save without the field (an older
  form or script) keeps the saved style. No migration: it is one more key in the existing setting row.
- **Rejected-all review (G-QC-3).** `seo-agent/app/flows/media.py`: when the reviewer accepted none of the images after
  the last attempt, nothing is described or stored; the flow raises `ReviewRejected` and the job fails with code
  `review_rejected` and the reason, including the reviewer's advice ("The image reviewer accepted none of the 2
  images after 2 attempts, so none was kept. Reviewer's advice: …"). All-unsafe ends the same way. The draft's settle
  records that note on the row, flags the draft `visual_review_rejected` and puts no image in. A job from before this
  change that kept the closest image is still held as D-348 says. `review_rejected` is its own `error_category`.
  Draft images ask with `review: false` (D-146), so this changes the Media page's reviewed jobs and any draft image a
  person asks to have reviewed.
- **Observability.** `moks_editorial_image_plan_total{source, outcome}` (source `requirement`, `heading`, `body`;
  outcome `planned`, `reused`, `unmet`), and the "draft images planned" log line counts requirements, entries from
  requirements and from headings, reuses and unmet ones. The agent logs `media_review_rejected`.
- **Known failure cases.** A diagram requirement for a section the edit removed: an unmet row saying so. All
  candidates rejected: no image, the reviewer's note on the row and a flag.
- **Rollback.** Revert the PR. No migration. A saved `styleProfile` key is ignored by the old code (the schema strips
  it on the next save); unmet rows stay as failed rows with their note, which the old code shows and Retry images
  would then ask for (the old planner).
- **Tests.** `tests/editorial-image-requirements.test.ts` (pure: mapping, every requirement accounted for, the numbers
  a maximum, existing images, Git articles, reading the list, headings, the style in prompts and settings; 8 of 10
  fail on master). `tests/editorial-research-drafting.test.ts` (database: requirement-first plan with an unmet row and
  no job, Retry images skipping it, the description in the diagram request, the metric; the style in the cover job's
  prompt and kept on an older save; reuse across two drafts of one article with no new job and the image placed; a
  `review_rejected` job giving no image, the note and the flag). `seo-agent/tests/test_media_flow.py` (nothing
  accepted after retries: no metadata call, no store, job failed `review_rejected` with the advice; all unsafe:
  `review_rejected`).
