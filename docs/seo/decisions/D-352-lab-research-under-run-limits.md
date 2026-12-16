## D-352 Lab research and vision calls count toward the run's cost and token cap (Phase 07, 2026-12-16)

**Asked.** Phase 07 took Phase 01's row 18 (`docs/engineering/editorial-gap-analysis.md`): add the Lab research cost to
the run's cost and token cap, route it through LiteLLM, and put the vision and prompt-review calls under the cap
(findings G-AI-2, G-AI-3 and G-AI-4).

**Before.**

- G-AI-3: a Lab research run (D-232: the Claude Code CLI in a lab pod, asked by the Editorial Researcher's
  `lab_research` tool) returned its cost to the researcher, but the cost was never added to the flow run's cost, and its
  tokens never reached the crew's token cap. A researcher could start research runs after its own cap was reached.
- G-AI-2: the CLI's model calls go to `SEO_LAB_RESEARCH_LLM_BASE_URL`. Production points it at the in-cluster LiteLLM
  (jithendar.com `kubernetes/seo-agent-40-seo-agent.yaml`: `http://litellm.rag.svc.cluster.local:4000`, the same host
  as `LITELLM_BASE_URL`), but nothing in the code stopped it from pointing anywhere else.
- G-AI-4: the image reviewer's and librarian's vision calls (`app/crews/visual.py`, `_look`) run outside the Visual
  crew, and `visual_auditor_flow` makes one Visual Auditor vision call per image of a draft, so no per-run limit stopped
  them. The prompt review (D-116) already added its usage to the crew run
  (`prompt_review.review_tasks` calls `run.add`), so it counted toward the cap before this change.

**Decided.**

- **Lab tokens and cost.** The lab runner keeps the CLI's `usage` with its cost (`app/lab_runner.py`), the researcher's
  answer carries it (`lab_research.shape_result`, `usage`), and `research_cost` reads both. Inside a crew run the
  `lab_research` tool adds each research run's usage to the crew run (`ToolContext.crew_run`, set by `run_crew`), so its
  tokens count toward `CREW_MAX_TOKENS_PER_RUN` like the crew's own calls (cache reads excluded, D-160). Once the cap is
  reached the tool refuses to start another research run, and the crew's next model call stops at the cap as before.
- **Run cost.** `content_research_agent_flow` adds every research run's cost and tokens to the flow run's cost and tokens,
  also when the researcher fails or pauses on a budget. The research step records `lab_research_runs`,
  `lab_research_cost_usd` and `lab_research_tokens`. The cost is what the CLI reported from LiteLLM's prices. A lab
  image older than this change sends no usage: its cost still counts, its tokens do not.
- **Routing.** The research mode stays off unless `SEO_LAB_RESEARCH_LLM_BASE_URL` is on the same scheme and host:port as
  `LITELLM_BASE_URL` (when that is set). The Lab settings page lists it as the setting to fix. Production already
  matches, so nothing changes there.
- **Vision calls.** The media flows make no reviewer or librarian vision call once the run's tokens reach
  `CREW_MAX_TOKENS_PER_RUN`. The image is kept for the person to check ("not checked: this run reached its token cap"),
  and no alt text is invented, as when a model cannot see. The run's total tokens are compared, cache reads included,
  which is stricter than a crew's cap.
  `visual_auditor_flow` stops the same way: an image left once the run's tokens reach the cap is reported as not
  judged ("this run reached its token cap"), never as passed.
- Not changed: embeddings mode `api` (a third-party OpenAI-compatible endpoint, off by default) is not a model call and
  production uses the in-cluster Ollama (`EMBEDDINGS_PROVIDER: ollama`). It stays as documented in `app/embeddings.py`.

**Tests.** `seo-agent/tests/test_lab_research.py` (usage parsing, an older image without usage, the cap refusing a third
research run, the routing check), `tests/test_research_drafting.py` (two research runs' cost and tokens in the research
run's totals), `tests/test_media_flow.py` and `tests/test_quality_flows.py` (no vision call past the cap).

**Rollback.** Revert the commit. No migration and no stored data change: runs recorded with Lab cost keep it.
