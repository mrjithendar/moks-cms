## Lab research and vision calls under the run's limits, Phase 07 (D-352, 2026-12-16)

A Lab research run's cost and tokens now count in the research run's cost and in the crew's token cap, the research
mode refuses a model URL that is not the LiteLLM host, and image review and alt-text calls stop at the run's token cap
(Phase 01 row 18: G-AI-2, G-AI-3, G-AI-4). Details and rollback: [D-352](../seo/decisions/D-352-lab-research-under-run-limits.md).

- `seo-agent/app/lab_runner.py`, `app/lab_research.py`: the CLI's token usage is kept; `cli_usage`, `research_cost`.
- `seo-agent/app/tools/__init__.py`, `app/crews/common.py`: the `lab_research` tool adds each research run to the crew
  run and refuses once the cap is reached.
- `seo-agent/app/flows/content_research.py`: research runs' cost and tokens in the flow run's totals and step detail.
- `seo-agent/app/config.py`: `SEO_LAB_RESEARCH_LLM_BASE_URL` must be on the `LITELLM_BASE_URL` host.
- `seo-agent/app/flows/media.py`, `app/flows/quality.py`: no vision call past `CREW_MAX_TOKENS_PER_RUN`.
- Tests: `seo-agent/tests/test_lab_research.py`, `test_research_drafting.py`, `test_media_flow.py`, `test_quality_flows.py`.
