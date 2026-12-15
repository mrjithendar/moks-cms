## Phase 08: engineering-grade content writing (D-346, 2026-12-15)

Reviewed draft_topic_flow, the Content Writer's catalogue entry and prompt, its schemas and its registry skills on
master `b63ed8f`. Gaps: one prompt for every article; author notes, code examples and diagram asks in the brief never
reached the writer; the avoid-list was prompt-only; Improve and Regenerate rewrote the whole post.

- Ten writing formats (code, both sides) with a Format select on the Calendar item's Brief and deterministic
  inference when it is empty; the format sets the writer's guide, tags, skill kinds and allowed content types.
- Writer gets author notes, code examples, diagram asks and the format; returns image requirements (`agents-v7`).
- Deterministic writing checks (`seo-agent/app/flows/writing.py`): severe ones go back to the writer once, the rest are
  warning flags for the editor.
- Skills: technical-accuracy 1.0.0, technical-formats 1.0.0 (new); editorial-writing 2.0.0; seo-content-optimization
  1.1.0; lock file and fixture regenerated.
- Rewrite sections: Calendar button, `GET|POST /api/admin/seo/calendar/{id}/sections` (audit
  `calendar.rewrite_sections`, 10 per 10 minutes), `startSectionRewrite`, draft_topic_flow section mode, callback
  `POST /calendar/{id}/sections` with a hash-guarded splice; a failed rewrite leaves the item's pipeline alone.
- User guide (Editorial calendar), flow descriptions, `docs/seo/SKILLS.md`, `docs/engineering/content-writing.md`.
- Tests: `seo-agent/tests/test_writing.py`, `seo-agent/tests/test_section_rewrite.py`, `tests/editorial-sections.test.ts`,
  updated skill registry and drafting tests.
- Evaluation: 136 published human-written articles, $0 (no model calls): 1 wording false positive; generated-article
  quality is not measured yet (needs live runs).
- No migration. Rollback: revert the PR; stored `format` brief keys and `trigger = 'sections'` draft rows are ignored by
  the old code (a superseded section row is inert).
