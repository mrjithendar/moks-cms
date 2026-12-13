## Specialized agents in three logical crews (D-175, 2026-12-06)

- **Why.** Phase 3 of the editorial CrewAI plan: reusable agents for the workflows to come.
- **What changed.**
  - seo-agent `app/agents/`: `catalogue.py` (seven agents in the Editorial Intelligence, Visual Quality and Performance
    Intelligence crews), `schemas.py` (structured input and output), `aliases.py` (`cms-primary`, `cms-fast`,
    `cms-vision`), `runner.py` (`run_agent`: one agent per execution, timeouts, retries, error codes, execution metadata).
  - seo-agent `app/langfuse.py` + `app/tracing.py`: optional Langfuse export of agent executions (OTLP, metadata only).
  - seo-agent `app/config.py`: `CMS_MODEL_PRIMARY/FAST/VISION`, `CMS_AGENT_TIMEOUTS`, `CMS_AGENT_RETRIES`,
    `LANGFUSE_HOST/PUBLIC_KEY/SECRET_KEY`. `app/metrics.py`: `seo_agent_runs_total`, `seo_agent_duration_seconds`.
  - Tests: `test_agents.py`, `test_agents_runner.py`, `test_langfuse.py`.
  - Docs: `docs/seo/CREWS.md` (Specialized agents), `docs/LLM_GATEWAY.md` (aliases), `seo-agent/README.md`, D-175.
- **Manual steps.** None. The tiers use the service's current aliases (nothing to add in LiteLLM). For Langfuse,
  later: deploy it and set the three `LANGFUSE_*` values in `seo-agent-env`.
