## D-348 Content-aware visuals (Phase 09, 2026-12-15)

- **Why.** The owner's Phase 09 asked for visuals based on the actual article, placed where they help understanding and
  never as decoration; no duplicate visuals across articles; accurate captions and alt text; editable diagram sources
  (draw.io and Mermaid); genuine screenshots only; provenance and AI disclosure; cost and duration; regenerating one
  visual; a person's choice kept; stale jobs never overwriting newer choices; tests for retries, concurrency, provider
  failures and superseded images.
- **Already in place (not new here).** LiteLLM as the only image gateway and background jobs on the Visual crew
  (D-112, D-114); the draft image plan, placement and history rows (`seo_draft_images`, D-153); alt text written from
  the finished image; drawn infographics and draw.io diagrams checked against the article's words (D-141, D-209); the
  AI-generated label on reader pages (D-143); Lab terminal captures stored as verified output (`seo/captures`); job cost
  in `media_generation_job.usage`; R2 storage, AVIF/WebP variants and width/height on images.
- **What changed.**
  1. *Which sections get a visual* (`src/lib/editorial/visual-need.ts`, used by `chooseSections`). Deterministic: a
     diagram for a section with at least two signals (system terms, figures, dates, three or more ordered steps); an
     illustration for a section of 80+ words that explains a mechanism; none for the introduction, framing sections
     (conclusion, FAQ, takeaways, references), sections that already have a visual, or opinion without a mechanism. The
     owner's numbers stay the maximum, never a quota. The reason is stored on the row (`generation.plan.reason`).
  2. *No invented evidence* (`src/lib/media-gen/evidence.ts`). A person's prompt asking an image model for a
     screenshot, terminal or console output, logs, a monitoring dashboard or a metric chart is refused (400) with where
     real evidence comes from (the Lab). Since the Phase 15 review (2026-12-16) that includes a terminal, prompt or
     monitor shown next to commands, logs or metrics, and a style word ("stylized", "abstract") no longer exempts a
     request that names real output. The site's own article-image prompt forbids such pictures. An AI image whose
     alt text or title calls it a screenshot or real output is listed among its alt text issues.
  3. *Mermaid source* (`src/lib/diagrams/mermaid.ts`). Every diagram drawn from a draw.io file, and every architecture
     infographic spec, gets the same diagram as Mermaid text in `diagram_source.mermaid`, written from the checked
     model (no new labels), refreshed when a person uploads an edited .drawio.
  4. *Duplicates across articles* (`src/lib/media-gen/fingerprint.ts`). Each finished picture gets a 64-bit difference
     hash (sharp, already a dependency), kept in `generation.fingerprint`. An illustration whose file or picture
     matches one used in another article's draft (checksum, or 6 bits or fewer apart, compared with the newest 5000) is
     not put in the draft; a diagram with the same file is not either; a matching cover is flagged. Flag
     `visual_duplicate`.
  5. *Reviewer holds* (G-QC-3). When the image reviewer accepted none of the images and the job kept the closest one,
     the image stays in the media library and is not put in the draft. Flag `visual_review_rejected`.
  6. *Regenerate one visual* (`regenerateDraftImage`, `POST /api/admin/editorial/images/[id]/regenerate`, Regenerate on
     the review page). A new job for the same place; the earlier version stays in the media library and in
     `generation.history` (ten kept). Refused (409) while one is being made, for Lab captures and a person's images,
     for a post that is no longer a draft, and for an approved draft. Audited `editorial.image.regenerate`.
  7. *A person's choice and stale jobs.* Every write after a job finishes checks the row still waits on that job, so a
     retried or regenerated image is never overwritten by an earlier job that finishes late. A finished image replaces
     only what it was meant to replace (nothing, the Git file's planned cover, or the earlier version); if a person
     changed it meanwhile, their image stays (`generation.personChose`) and retry leaves the row alone.
  8. *Provenance, cost and duration* on every row: `generation.provenance` (Lab capture, drawn by the site, image model
     through LiteLLM, media library) with its reader-facing disclosure, `costUsd` and `requests` from LiteLLM's usage,
     `attempts` and `durationMs`. The review page's Images and diagrams panel shows them with the plan's reason,
     Regenerate and Copy Mermaid; images carry width and height so they do not shift the layout.
- **Not changed.** No migration (all new data is in the existing `generation` and `diagram_source` jsonb columns), no
  new service, no menu or settings change, no change to the seo-agent's flows, LiteLLM aliases or budget. Rollback is a
  revert of the PR: rows written meanwhile keep extra jsonb keys that the old code ignores.
- **Known limits.** Duplicate detection reads the newest 5000 draft images; near-duplicates are not checked for SVG
  images or for pictures storage cannot read (they are still checked by checksum). Mermaid is written for draw.io
  diagrams and architecture specs only. The guard reads English and ten other languages (es, pt, fr, de, it, pl, ru,
  hi, zh, ja, ko) by fixed word lists; a language or wording outside them can still get through, so the guard is a
  first check, not proof. Only server-built prompts skip it, by `JobDeps.sitePrompt`, never by matching the text
  (2026-12-16 follow-up to the Phase 15 review).
