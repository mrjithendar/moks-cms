## D-175 Specialized agents in three logical crews, LiteLLM tiers, Langfuse as an option (2026-12-06)

- **Why.** Phase 3 of the editorial CrewAI plan (owner, 2026-12-06): reusable specialized agents for the workflows of
  the later phases. The Editorial Intelligence crew has five agents, the Visual Quality crew one and the Performance
  Intelligence crew one, on the LiteLLM tiers `cms-primary`, `cms-fast` and `cms-vision`, with Langfuse tracing.
- **Agents, not crew runs.** A workflow runs one agent per step (`run_agent`), so no step pays for agents it does not
  need. The crews are groupings in the catalogue (`app/agents/catalogue.py`), not services or fixed pipelines. Ranking,
  scheduling, database writes and publishing stay in deterministic Python.
- **Same runtime as the other crews.** A crew agent runs through `crews/common.py`, so the LiteLLM adapter, the tool
  allowlist, skills, the token cap, the wall clock, cancellation, spans and metrics are the existing ones, not copies.
  The Visual Auditor is one structured call, because a CrewAI agent cannot send images to the model.
- **New crew keys.** `editorial_intelligence`, `visual_quality` and `performance_intelligence`. Reusing `editorial` or
  `visual` would hand these agents the older crews' skills and per-agent models.
- **Tiers on the current aliases** (owner, 2026-12-06, after the Phase 1 audit's D-2). `cms-primary`, `cms-fast` and
  `cms-vision` are logical roles. By default primary and vision resolve to `LITELLM_MODEL` (`cms-claude-sonnet-latest`)
  and fast to `LITELLM_MODEL_FAST` (`ops-claude-haiku-latest`). `CMS_MODEL_*` can point a tier at another alias and
  `SEO_CREW_MODELS` one agent. Rejected: new LiteLLM aliases named `cms-*`, which would make every agent call fail with
  `model_access` until they were added by hand.
- **Replace, not wrap** (owner, 2026-12-06, the audit's D-10, for the agents). Five of the seven agents do jobs older
  agents do (`editorial.researcher/writer/reviewer/seo_editor`, `planning.planner`, `topic_validation.reviewer`). These
  agents become the editorial agents. Each later phase switches its flow over and retires the older agent in the same
  phase, so there is never a second live path. The older skills that name `editorial.*` must be re-pointed to the new
  keys when their agent is retired.
- **Timeouts and retries are the owner's numbers.** Per agent they come from `CMS_AGENT_TIMEOUTS` and
  `CMS_AGENT_RETRIES`. Without them, the crew time limit and one retry apply, as CrewAI's own `max_retry_limit` does.
  Only a transient failure is retried.
- **Failures are results.** `run_agent` returns a failed result with an error code. A budget refusal still raises (as a
  `BudgetExceeded`), so a flow pauses as it does for every crew.
- **Honest sources by code.** A source the agent was neither given nor fetched is removed from the strategist's evidence
  and from the researcher's sources and facts. The strategist always answers once per topic: a skipped topic is `held`.
- **Langfuse as an option (D-51 stays: not deployed).** An extra OTel span processor sends only agent executions and
  their subtree to Langfuse's OTLP endpoint, without the Langfuse SDK and with metadata only. Off unless all three
  `LANGFUSE_*` settings are set.
- **Not in this decision.** The workflows that call these agents and the retirement of the older agents (the later
  phases), the Admin's crews catalogue and editor for them (they are not in `crews/config.py`'s registry yet), and the
  Grafana panels for `seo_agent_*`.
