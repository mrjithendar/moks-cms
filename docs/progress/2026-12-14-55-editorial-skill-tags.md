## Editorial skill tags restored (D-284, KAN-123, 2026-12-14)

- `seo-agent/app/crews/skills.py`: `editorial_tags` is back (intent, source, `queries:many` at 3 queries, `revise`);
  `SUCCESSORS` gives `editorial.researcher` / `editorial.writer` skills to the Phase 3 researcher and writer.
- `seo-agent/app/flows/content_research.py`, `draft_topic.py`: `run_tags` adds the brief's editorial tags to the
  researcher's, writer's and gap check's `task:` tags; `revise` when the run has feedback (Improve, Regenerate).
- `src/lib/seo-agent/callbacks.ts`: `calendarBrief` sends `calendarSource` (`sourceOf`, D-283).
- `src/lib/seo-agent/skills.ts`, `docs/seo/CREWS.md`: tag help lists the real source values.
- Tests: `seo-agent/tests/test_skills.py`, `seo-agent/tests/test_research_drafting.py`, `tests/agent-skills.test.ts`.
