## D-54 Versions and the APIs checked
The brief asks for the latest stable releases; the v1–v3 rule is the newest stable release at least two weeks old
(cut-off 2026-10-27). Checked on PyPI/npm on 2026-11-10:
- **crewai 1.15.30** (kept; 1.15.39 is one day old). APIs read from the installed package, not from memory:
  `Flow[State]`, `@start`/`@listen`/`@router`/`or_`, `kickoff_async(inputs=…)`, state restored by `inputs["id"]`,
  `FlowPersistence` (`init_db`, `save_state`, `load_state`; sync), `@persist(backend)` at class level with an instance
  `persistence=` that overrides it, `suppress_flow_events`, `BaseLLM.call`, `Crew(max_rpm=…)`, `Agent(max_rpm, max_iter,
  max_execution_time, allow_code_execution)`. Differences found and handled: (1) a Flow auto-creates CrewAI's unified
  `Memory` (LanceDB, which v3 excluded) unless the class sets `_skip_auto_memory`; (2) `@persist()` without a backend
  creates a SQLite `flow_states.db` even when an instance backend is passed (hence `INSTANCE_ONLY`, D-57); (3) a router
  label equal to a method name is refused (labels carry a `to_` prefix); (4) `@start`/`@listen` methods inherited from a
  base class are not registered (each job flow is built by a factory); (5) a flow method named `validate` shadows
  pydantic's `BaseModel.validate` (renamed `validate_draft`; mypy found it).
- **anthropic 2.3.0** (newest ≥ 2 weeks; 2.7.0 is one day old). LangChain's `ChatAnthropic` is gone; the official SDK is
  called directly: `messages.parse(output_format=Model)`, `messages.create`, `messages.stream`, and the beta namespace
  for Sonnet/Opus with `betas=["server-side-fallback-2026-07-01"], fallbacks="default"`. 2.x sends API version
  2026-10-21: no `temperature`/`top_p`/`top_k` are sent (none were), credentials as `Authorization: Bearer`. Usage:
  `input_tokens` is already the uncached part; cache reads/writes come separately. A test checks the exact request body.
- **mcp 1.30.0** (newest 1.x). mcp 2.3.0 is the newest stable, but crewai 1.15.30 requires `mcp<2`. FastMCP: Streamable
  HTTP (`streamable_http_app`, `stateless_http`), `TransportSecuritySettings` (Host/Origin), `token_verifier` +
  `AuthSettings(resource_server_url, required_scopes, validate_token_resource=True)` (401 + `WWW-Authenticate
  resource_metadata`, 403 `insufficient_scope`), `ToolAnnotations`.
- **reportlab 5.1.0** (report PDFs, D-61). **MCP Inspector 2.12.0** for manual verification.
- Removed: langgraph, langgraph-checkpoint-postgres, langchain-core, langchain-anthropic, langchain-text-splitters
  (177 → 161 locked packages).
