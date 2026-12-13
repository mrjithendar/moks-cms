## D-41 Library versions and the two-week rule
The brief asks for the latest stable releases. The v1/v2 rule is the newest stable release that's at least two weeks
old at install time. On 2026-11-10 that gives `langgraph==1.2.18`, `langgraph-checkpoint-postgres==3.2.0`
(`langgraph-checkpoint` 4.3.1), `langchain-core==1.7.0`, `langchain-anthropic==1.7.6` (anthropic SDK 1.17.0),
`langchain-text-splitters==1.1.3`, `crewai==1.15.30` (pydantic 2.12.5, which crewai caps below 2.13),
`fastapi==0.162.0`, `uvicorn==0.54.0`, `psycopg[binary]==3.3.6`, `psycopg-pool==3.3.3`, `onnxruntime==1.31.1`,
`tokenizers==0.23.3`, `numpy==2.5.4`, `prometheus-client==0.26.0`, `opentelemetry-sdk`/`-exporter-otlp-proto-http`
1.45.1, Python 3.13 (crewai needs < 3.14 and numpy ≥ 3.12). The direct pins are exact, and `uv.lock` pins all 177.
`tool.uv.exclude-newer = "2 weeks"` applies the same rule to transitive dependencies on every re-lock, Dependabot's
included (cooldown 14 days). API names were checked against the installed packages: `interrupt`, `Command(resume=)`,
`RetryPolicy`, `AsyncPostgresSaver`, `with_structured_output(include_raw=True)`, and CrewAI `Agent`/`Task`/`Crew`/
`Process.sequential`/`BaseLLM.call`. pip-audit's own dependencies conflict with crewai's `tomli-w` pin, so CI runs
it in isolation (`uvx`) on the exported production lock.
