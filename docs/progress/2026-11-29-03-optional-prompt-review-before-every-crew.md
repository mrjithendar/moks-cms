## Optional prompt review before every crew (2026-11-29, owner request, D-116)

- **Agent** `crews/prompt_review.py`, called by `run_crew`; settings group `crew-prompts` (`CREW_PROMPT_REVIEW_MODEL`,
  empty: off); metric purposes. Fixed: `custom_flow` now adds its crew steps' tokens and cost to the run.
- **Web app** the group's card under Settings → AI & models → AI & drafts; user guide.
- **Verified locally** (2026-11-29): web lint, typecheck, 1,637 tests (1 skipped); agent ruff, mypy, pytest with
  pgvector Postgres: 772 passed, 3 skipped, 7 LightGBM ML tests fail for want of libomp on this Mac; a run
  pod's container (D-114) reads the alias saved in the admin; LiteLLM 1.111.1
  translating the request for OpenAI's endpoint (network mocked); web + agent + Postgres with a fake gateway: saved the
  alias in the browser, ran a two-task custom crew, saw the review call, its notes in both agent prompts, and the run's
  tokens and cost.
- **Not verified**: a real OpenAI model; the LiteLLM build mk4 runs; mk4. `next build` is left to CI.
- **Manual (owner)**: add the OpenAI model in LiteLLM and allow it for the agent's key, then name it in the setting.
