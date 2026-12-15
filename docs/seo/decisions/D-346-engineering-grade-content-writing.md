## D-346 Engineering-grade content writing: formats, writing checks and section rewrites (Phase 08, 2026-12-15)

**Asked.** Phase 08 of the owner's MOKS-CMS plan: better writing for a global technical audience, configurable content
formats instead of one template, reusable writing skills, no generic AI writing (generic intros, filler, keyword
stuffing, invented experience, benchmarks, output, costs or production claims), validated metadata, and editors able
to regenerate chosen sections without losing their other edits.

**Found (master `b63ed8f`).** draft_topic_flow (D-179) wrote every article with one prompt. The brief's author notes,
code examples and diagram asks never reached the writer. The avoid-list lived only in the prompt, so nothing checked it.
Improve and Regenerate rewrote the whole post. Metadata was already generated and checked (`validateNewArticle`), and
command output was already checked against lab recordings (D-202), so those were kept as they were.

**Done.**

- Formats (`seo-agent/app/flows/writing.py`, `src/lib/editorial/writing.ts`, the same ten keys, a test keeps them equal):
  Technical tutorial, Architecture explanation, Troubleshooting guide, Product comparison, Engineering case study, News
  analysis, Technical deep dive, Benchmark report, Opinion article, Release analysis. Each names the parts it needs
  (problem, why, prerequisites, architecture, implementation, examples, outcomes, validation, limitations, mistakes,
  operations, alternatives, references; no two formats the same) and a short guide for the writer. The item's Brief has
  a Format select; empty means automatic, picked deterministically from the brief (intent, title, angle, supporting
  queries, collection), default Technical deep dive. The format adds `format:<key>` and its skill task kinds to the
  writer's tags and narrows the allowed content types.
- Writer input: format, format guide, author notes, code examples and diagram asks from the brief; output adds image
  requirements (purpose, section, description, alt text; kept only for H2s the article has, alt text trimmed, a
  keyword-stuffed alt dropped) stored in the draft document. Prompt version `agents-v7`.
- Writing checks without a model (`writing_issues`): generic opening, filler and marketing phrases, closing sections
  that restate the article, repeated sentences, heading structure, keyword stuffing (focus keyword density), first-hand
  experience the author notes do not back (a lab recording covers "I ran", never production, team or years), numbers
  that no verified fact, lab recording or the person's own text holds, and production-usage claims. Text kept from the
  person's current draft is never flagged. Evidence and stuffing issues, a generic opening, and four or more style hits
  go back to the writer while it has an attempt left; everything else, and everything on the last attempt, becomes a
  warning flag (`writing:<code>`) in the editor's fact-check notes. Nothing blocks a save on wording alone.
- Skills: `technical-accuracy` 1.0.0 (accuracy, research synthesis, evidence-backed conclusions) and
  `technical-formats` 1.0.0 (architecture descriptions, practical examples, troubleshooting, validation, operations);
  `editorial-writing` 2.0.0 (global audience, clear explanations, editorial consistency, format not template, section
  mode, the avoid-list); `seo-content-optimization` 1.1.0 (SEO writing without stuffing). New task kinds
  `architecture`, `examples`, `troubleshooting`. The writer now has six registry skills, the per-agent limit (limits
  unchanged).
- Rewrite sections (Calendar → item → Rewrite sections): up to 5 unique H2 sections of a written draft or in-review post,
  with optional instructions. `startSectionRewrite` takes each section's sha256 when it is picked and starts
  draft_topic_flow with `sections`; the writer returns only those sections; the flow asks the web app to splice them
  (`POST /calendar/{id}/sections`, dry run first: the whole article is checked with `validateNewArticle`), then saves.
  The splice (`src/lib/editorial/sections.ts`) replaces a section only if its text still has the picked hash, keeps
  every other byte of the body, and writes through `updatePost` as the post's author (reason `ai-sections`), so it is
  a new revision and approvals of the old text lapse (D-340 content hash). A changed section is a conflict: nothing is
  written and the run stops without retrying. A retried save that already landed answers the same. A failed rewrite
  does not move the calendar item; its notes stay, and notes only about replaced text are dropped on save.
- No migration: the format is a brief key, section rewrites are `seo_drafts` rows with trigger `sections`.

**Evaluation.** `docs/engineering/content-writing.md`: the checks run over the 136 published, human-written
jithendar.com articles, no model calls ($0). Wording and SEO checks flagged 1 article (a sentence repeated twice); the
first-person check flagged 59, as it should without author notes. No generated-article sample was scored: that needs
live model runs, which wait for the owner (the rubric is in that file).

**Not done.** The image planner does not read `image_requirements` yet (stored for the editor and a later change).
Schema type stays derived from the content type. Formats are fixed in code, not owner-editable.
