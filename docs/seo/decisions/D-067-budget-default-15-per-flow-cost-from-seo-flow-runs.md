## D-67 Budget default $15; per-flow cost from seo_flow_runs
The admin month is estimated at $8–10.5 (COSTS.md), too close to $10. The default is now $15 in all three places (web
default, agent default, `seo-agent-config`). The per-flow breakdown reads `seo_flow_runs.cost_usd`, which the agent's
persistence already writes per run, so no column was added to `seo_llm_usage`; the remainder of the admin month is
shown as "outside flows". The 80 % alert (`SeoLlmBudget80`) already existed.
