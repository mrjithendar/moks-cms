## Discovery validates what it finds; Invalid topics; scheduling every 30 minutes (D-443, KAN-239, 2026-12-17)

- seo-agent: `app/flows/topic_validation.py` shared by `find_content_topics_flow` (new `validate` step, up to 30
  topics a run) and `validate_calendar_topic_flow`; `app/schedules.py` `schedule_precheck` for the 30-minute row.
- Web: migration 0142 (`schedule-topics`, `*/30 * * * *`) with rollback; peek on
  `POST /editorial/topics/schedule/candidates`; Calendar status Invalid topics, default list only validated topics and
  calendar items; Revalidate label; user guide.
- Commands: `uv run --frozen ruff check app tests`, `uv run --frozen mypy app`, `uv run --frozen pytest -q`;
  `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`.
- Open: free-slot cap for the 30-minute run, remembering rejected topics, dedupe before validating (owner's call).
  Production: finder stays off and the editorial pause stays on.
