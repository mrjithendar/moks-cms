## Image and video generation as background CrewAI jobs through LiteLLM (2026-11-29, owner brief, D-112)

- **Web app** `src/lib/media-gen/` (LiteLLM media client, capabilities from model info, service, jobs + watchdog,
  direct runner, agent callbacks), `/api/admin/media-gen/*`, Media → Generate (create, live job, history), rewritten
  editor dialogs, Settings → Image & video generation + Generation limits, media tags and "Generated with AI" details,
  migration 0047. Removed `gemini.ts`, `image-generation.ts`, `video-generation.ts`, their routes and settings.
- **Agent** `crews/visual.py`, `flows/media.py` (both flows schedulable, not MCP), webapp `media_*` calls; news covers
  use the LiteLLM image alias.
- **Verified locally** (2026-11-29): web 1,624 tests; agent 705 tests (7 LightGBM ML tests need libomp, which this Mac
  lacks); typecheck, lint, ruff, mypy, production build; live run of web + agent + Postgres + S3 emulator + LiteLLM 1.111 with a fake upstream: image and
  video jobs, editor dialog at 1440 px and 375 px, cancel, duplicate submit, reference edit, direct mode.
- **Not verified**: real image/video models; mk4.
