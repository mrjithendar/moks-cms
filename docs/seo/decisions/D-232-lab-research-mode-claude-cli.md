## D-232 The lab's research mode: the Claude Code CLI researches a question in a lab pod (KAN-97, 2026-12-14)

- **Why.** Step 6 of the lab plan (KAN-90): the researcher can hand one hard question to a Claude Code CLI session that
  runs offline in the lab, and get back findings, sources and the commands it ran as JSON.
- **Shape.** A third lab Job mode, `research` (`LabJobMode`; not a `LabMode`, so `/internal/lab/run` can never ask for
  it). `POST /internal/lab/research` (agent token or the lab run token) takes `{question, run_id}`; the LabManager
  creates the Job from its own template (`SEO_LAB_RESEARCH_JOB_TEMPLATE`), and the pod runs
  `claude -p … --output-format json --max-turns N --mcp-config … --strict-mcp-config` with `--allowedTools` the six
  research tools + Read/Grep/Glob and `--disallowedTools` WebFetch, WebSearch, Bash, Edit, Write, NotebookEdit, Task,
  Agent. Telemetry, error reports and the auto-updater are off; HOME is the run's /tmp folder.
- **Research tools.** `/internal/lab/research-mcp/<job>` on this agent (port 8080, which lab pods can already reach
  for their callback) is an MCP server (stateless Streamable HTTP) that answers only the open run's one-time token. Its
  tools are the Editorial Researcher's own code (app/tools ToolContext, run_id = the flow run, so web searches are
  recorded and budgeted as D-191): `web_search`, `official_site`, `fetch_page`, `release_versions`, `search_site`, plus
  `search_knowledge` (moks-rag seo_intel + repos). The pod gets no internet route; the tools run outside it.
- **Models.** `ANTHROPIC_BASE_URL` = the in-cluster LiteLLM (`SEO_LAB_RESEARCH_LLM_BASE_URL`), `ANTHROPIC_MODEL` = the
  owner's alias (`SEO_LAB_RESEARCH_MODEL`), `ANTHROPIC_AUTH_TOKEN` = a lab-only LiteLLM key that the research Job template
  reads from a Secret (jithendar.com: `seo-lab-research`, key `litellm-key`, optional). This agent never sees the key.
  LiteLLM records spend per key, so lab research shows up on its own on the LLM usage page.
- **Untrusted output.** The CLI must answer with one JSON object; `shape_result` keeps it, labels it `untrusted`, and
  marks each source `read: true` only when a research tool actually fetched that page during the run. The researcher's
  `lab_research` tool counts only those as sources read. Sources tried in order: DataForSEO web search → moks-rag → the
  site's articles → open question ("not verified").
- **The CLI.** `claude` 2.1.346 is built into the lab image from `lab_tools.toml` (npm's platform package, the native
  binary; sha256 taken after npm's sha512 integrity matched). About 305 MB: too big for a run's 128Mi /tmp, so not a
  cache tool. The lab image grows to about 2.15 GB (LAB_IMAGE_MAX_MB is 2500).
- **Off until the owner sets it (no preset values).** The mode refuses to run until all of
  `SEO_LAB_RESEARCH_JOB_TEMPLATE`, `SEO_LAB_RESEARCH_LLM_BASE_URL`, `SEO_LAB_RESEARCH_MODEL`,
  `SEO_LAB_RESEARCH_MAX_TURNS` and `SEO_LAB_RESEARCH_TIMEOUT_SECONDS` are set (`Settings.lab_research_missing`), and the
  pod refuses without the key. The Editorial Researcher gets `lab_research` only with `SEO_LAB_RESEARCH_CREW=true`
  (plan decision: crew starts research on its own or not; default no).
- **Owner decisions still open.** The lab key's models, fallback aliases and spend limit (created by hand in LiteLLM,
  D-110); max turns and time limit; whether research may use the jithendar admin MCP (not offered: only DataForSEO and
  moks-rag); whether the crew may start research runs.
- **Not done.** Other AI CLIs (llm, aider): Python/npm, need step 3's mirrors. Docling on stored pages as a research
  source.
