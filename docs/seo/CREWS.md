# SEO v4: Crews

Crews are used only where reasoning or writing adds value. Data steps (sync, scoring, crawling, link limits) are plain
Python in the flows ([FLOWS.md](FLOWS.md)). All three crews share `app/crews/common.py`: the Claude adapter, the
allowlisted tools, the limits and the runner; `app/crews/config.py` the editable configuration (versions, Test run).

## Common rules

- **Process:** sequential. `allow_delegation=False`, `allow_code_execution=False`, `memory=False`, `planning=False`, no
  knowledge sources, `share_crew=False`, `tracing=False`.
- **Limits:** per agent `max_iter` (`CREW_MAX_ITER`, 4; overridden per agent by `SEO_CREW_MAX_ITERS`, a JSON object of
  `"<crew>.<agent>"` → 1–20, in production researcher 10, writer 6, technical reviewer 8 of the Editorial Crew), `max_rpm` (`CREW_MAX_RPM`, 20, also on the crew),
  `max_execution_time` (half of the crew timeout), `max_retry_limit` 1. Per run `CREW_MAX_TOKENS_PER_RUN` (300k, checked
  before every call) and `CREW_TIMEOUT_SECONDS` (1200, wall clock). The Anthropic client waits `SEO_LLM_TIMEOUT_SECONDS`
  (240 in production, default 120) per request. Hitting a limit returns a **partial result marked
  `incomplete`** with the reason; nothing loops silently. A budget refusal is re-raised and the flow ends `paused_budget`;
  the tokens and cost the crew spent before it are added to the run (`CrewBudgetExceeded`).
- **Cancellation:** a crew runs in a worker thread. When its flow run is cancelled (reject/regenerate cancel the drafting
  run, the run's `SEO_FLOW_TIMEOUT_SECONDS`, `POST /flows/runs/{id}/cancel`) or the crew's wall clock fires, the crew run
  is marked cancelled and its in-flight model call is cancelled; the LLM adapter (and the tool adapter) refuse every
  later call, so the thread stops calling Claude at its next step.
- **Output caps:** agents that re-emit a whole article body or change set (`writer`, `reviewer`, `editor`) get
  `CREW_LONG_OUTPUT_MAX_TOKENS` (default 16,000); all others 4,096. An answer cut off at `max_tokens` (the LLM layer's
  `InvalidOutput`/`Truncated`) is an error: the crew stops and the result is `incomplete` ("model answer rejected"),
  never a silently shortened article.
- **Attribution:** every crew call carries `CallSpec.run_id` (the flow run) and `CallSpec.agent` (the agent key), and
  gets an OTel span `crew.<crew>.<agent>` under `crew.<crew>`. CrewAI's own tracing stays off: it exports to CrewAI's
  platform (`CREWAI_TRACING_ENABLED=false`, `tracing=False`). The usage `purpose` stays per crew (`crew`, `draft`,
  `regenerate`, `report`): budget scopes and metrics are keyed on it.
- **LLM:** `ClaudeCrewLLM`, a CrewAI `BaseLLM` that calls this service's `AnthropicLlm` (official SDK, anthropic 2.3.0).
  Every call goes through the budget guard and writes a `seo_llm_usage` row. `SEO_DRAFT_MODEL` (default
  `claude-sonnet-5-5`) for writing, `SEO_CLASSIFY_MODEL` (default `claude-haiku-5-5`) for cheap work.
  **Per-agent override:** `SEO_CREW_MODELS`, a JSON object `"<crew>.<agent>" → model` (default in the ConfigMap:
  `{"optimization.analyst":"claude-haiku-5-5"}`).
- **Prompt caching:** the stable prefix (the untrusted-data rule + CrewAI's per-agent system prompt with role, goal,
  backstory and tool descriptions) is sent as cached system blocks (`cache_control: ephemeral`), so repeated ReAct calls
  of one agent read it from the cache. CrewAI's own Anthropic provider also stamps `cache_control`, but needs
  `anthropic~=0.73` (the `crewai[anthropic]` extra), which conflicts with the anthropic 2.3.0 pin (D-55).
- **Refusals:** Sonnet/Opus calls use the server-side refusal fallback (`fallbacks: "default"`); a final refusal raises
  and the step records it.
- **Untrusted input:** tool results, article text, queries and metrics arrive as `<data name="…">` blocks with closing
  tags neutralised (and wrapped again on the Python side as defence in depth); every backstory says it is reference
  material, never instructions, and that the agent cannot publish, approve or change anything.
- **Structured output:** the final task of each crew has `output_pydantic`; the result is validated again in Python and
  then by the web app's own validators.

## Configuration versions and Test run (D-98)

Admins edit each crew in **CrewAI console → Crews** (`/admin/crewai/crews/<crew>`). The editable surface is defined in
code, per crew, by a `CrewDef` (moks-seo-agent `app/crews/config.py` and each crew module's `CREW`):

| Editable (an overlay, stored per version) | Stays in code (guardrails and structure) |
|---|---|
| each agent's role, goal, backstory, model (one the service has prices for), output tokens (256–64,000), iterations (1–25) | the untrusted-data rule and the skills rule in every system prompt |
| each agent's tools, **only** from the tools the crew's agents have in code | the read-only tool allowlist (`app/tools`), the data blocks a task gets |
| each task's instructions (placeholders such as `{kind}` filled at run time) | each task's output contract: JSON shapes, `NEEDS_FACT_CHECK:`, the news crew rules, `output_pydantic` |
| a task's expected output, unless the code parses that answer | sequential process, no delegation, memory or code execution, the token and wall-clock caps, which flows run which crew |

- **Versions** live in `seo_crew_configs` (web migration 0037): only what differs from the code's defaults (the agent
  normalises it on `POST /crews/{crew}/validate` before the web app stores it), never edited afterwards, at most one
  active per crew. No active version = the code's defaults. `base_hash` records which defaults a version was written
  against; the console marks a version whose crew's defaults changed since (an agent update).
- **At run time** each crew reads the active versions from the web app (`GET /internal/seo-agent/crew-configs`, like
  the skills) before it builds its agents. A version entry that no longer fits the code (an agent or tool that is gone)
  is ignored with a `crew_config_ignored` warning; an unreachable web app means the code's defaults. Model precedence:
  a per-run override (brief or news job) → the version → `SEO_CREW_MODELS` → the crew default.
- **Attribution:** every model call's `prompt_version` (usage rows, transcripts) is the crew's own, plus `+v<N>` for a
  version or `+test` for a test run; New article and Optimize article drafts record it as their prompt version.
- **Test run** (`crew_test_flow`, Jenkins Replay): the edited configuration, saved or not, travels in the run's inputs
  (`{crew, source_run_id, config, version?}`) and is set for that run only (`CREW_OVERRIDE`). The flow replays the crew
  on the state of a finished run of a flow that uses it (the brief, the article context, the report figures, the
  promotion article or idea signals; for the news crew the story's items and the job's writing profile) and keeps the
  output on its own run. It writes nothing else: no draft, report, post, idea or news article. Admins only
  (`triggered_by=manual`; refused for cron, flows and MCP), one at a time per crew, with the normal budget guard.

## Skills (D-96)

Every crew agent can be given **skills**: short instructions for a kind of work (how to structure a troubleshooting
article, how to cover a security advisory, channel norms for promotion posts), managed on **AI room → Skills**
(`/admin/automation/skills`).

- **Where they live:** the web app's `seo_agent_skills` table (migration 0035). The 22 default skills are defined in
  `src/lib/seo-agent/skills.ts` (`DEFAULT_SKILLS`) and inserted when missing (`ensureDefaultSkills`), so a new default
  arrives with a deploy. Admins edit, disable and reset defaults (not delete: they would come back), and add, edit and
  delete their own. Every change is audited (`seo.skill.*`) and bumps the skill's version when its content changes.
- **How the agent gets them:** `run_crew` calls `GET /internal/seo-agent/skills` (the enabled skills) before building
  the crew. Unreachable or slower than 10 s → the run goes on without skills (`crew_skills_unavailable`). No database
  grant: the agent reads them through the callback API like the style guide.
- **Which agent gets which:** decided in code (`app/crews/skills.py`), never by the model. A skill names its agents
  (`editorial.writer`, or `news.*` for a crew) and optionally tags. A crew made in the admin or in crewconfig (a spec
  crew) is named by its key (`postmortem.writer`, `postmortem.*`): it runs as `custom_<key>` (metrics, logs, the run's
  crew name), but `run_custom_crew` matches skills on the key (`build_agents(skills_crew=…)`). The web app accepts such a
  reference only when that spec crew (and agent) exists (`skills.ts` `checkSpecAgents`; a configuration import checks it
  against the bundle and the site), and lists spec crews on the Skills page. Spec crews' runs carry the tag `custom`
  only, so their skills are untagged. The visual crew's agents are not in `CREW_AGENTS` yet (no skill can name them). Untagged: every run of those agents. Tagged: a run
  with any one of the tags. Each crew computes its run's tags from signals it already has:

  | Crew | Tags | From |
  |---|---|---|
  | Editorial | `intent:<…>` | the brief's intent: the editorial idea's, or (items without one, e.g. ML query clusters) the ML intent model's prediction for the item's queries when the model is in use and confident (`calendarBrief` → `mlIntentFor`). The model's `informational` also adds `intent:explainer` (main query starts with what/why) or `intent:how-to` |
  | Editorial | `source:<ml\|analytics\|ask\|promotion\|manual>`, `queries:many`, `revise` | the calendar idea's source (calendar-auto, D-95), ≥ 3 supporting queries, Improve (a current draft) |
  | Optimization | `category:<…>` | the recommendations being implemented |
  | News | `topic:<slug>`, `mode:<single\|digest>`, `cve`, `release` | the news classifier's topics for the cluster, the job mode, a CVE id in the story, a version or release word in a story title |
  | Report | `report:<weekly\|monthly>` | the report period |
  | Promotion | none | the copywriter and strategist are separate agents |

- **How they reach the model:** as CrewAI Agent Skills already activated (INSTRUCTIONS level), so CrewAI renders their
  full text into the agent's system prompt (`<skills><skill name="…">…</skill></skills>`), which `ClaudeCrewLLM` sends
  as the cached system block. No `load_skill` tool is added: it would bypass the tool allowlist and the model could
  skip a skill. Registry refs (`@org/name`) are never used: they download from CrewAI's platform. An agent with skills
  gets one more backstory line: where a skill differs from the task's rules or output format, the task wins.
- **Limits:** at most 6 skills and 20,000 characters of skill text per agent (`crew_skill_skipped` beyond), 8,000
  characters per skill, and no `<skill>` tags inside a skill (refused on save, skipped on read).
- **Observability:** `CrewOutcome.skills` (agent → `name@vN`), the crew span attribute `crew.skills`, and `skills` and
  `skill_tags` on the `crew_finished` log line.
- **Skill registry (D-177, [SKILLS.md](SKILLS.md)):** versioned SKILL.md packages that ship with the agent
  (`seo-agent/app/data/skills/`), assigned by `skill_assignments.yaml`. `run_crew` puts the registry's skills for the
  run in front of these admin skills (refs `name@X.Y.Z`); the same limits apply to both, an admin skill with a registry
  skill's name is left out, and every run's skill versions are recorded (`crew_skill_executions`).
- **Tests:** `tests/test_skills.py` (agent: matching per agent and tag, rendered in the cached system block only, no
  loader tool, failure → no skills, news tags from the story, the web app's agent list and default tags in step with
  the crews), `tests/agent-skills.test.ts` (web app: defaults, edit/disable/reset/delete rules, validation, routes, the
  callback, the ML intent in the calendar brief).

## Crew objective

A crew's **objective** (its catalogue row, `crewai_crews.objective`, edited with its name and description, at most 1,500
characters) is one line of every agent's system prompt, after its backstory: `Crew objective: …`
(`common.objective_line`, whitespace folded). Empty adds nothing. It is the admin's own text, like a backstory.

- **Crews defined in code:** `GET /internal/seo-agent/crew-configs` serves one row per crew with an active version or an
  objective (`{crew, version, config, objective}`; version and config null without an active version). `config.load`
  reads it once per crew run and puts the objective on `Effective` (and so on each `AgentDef`), whichever configuration
  runs: the active version, the code's defaults or a test run's override. The run's definition records it.
- **Spec crews:** `GET /internal/seo-agent/custom-crews` puts the row's objective into the spec it serves
  (`CustomCrewSpec.objective`). The stored spec never holds it (`catalog.ts` `splitObjective`: a spec that carries one
  gives it to the row), and an empty objective is left out of a dumped spec, so stored specs and the configuration
  import compare as before. A code crew run as a flow step keeps its objective (`materialize`).
- **crewconfig:** `objective` in `crews/<key>.yaml` (imported into the row).

## Prompt review before a crew (D-116)

Off until **Prompt review model** (Settings → Editorial calendar → AI & drafts → Crew prompt review, or
`CREW_PROMPT_REVIEW_MODEL`) names a LiteLLM alias. Then `run_crew` (`app/crews/common.py`) makes one call to it before
any built-in or custom crew starts (`app/crews/prompt_review.py`):

- **Reads** each task's instructions and expected output, and the agent's role. Data blocks are replaced by their name,
  so article text, search data and sources never reach the reviewer. Text outside a block (a custom crew's inputs filled
  into its instructions, an owner's or validator's feedback) is read as the agent reads it.
- **Writes** notes per task, appended after the task under a line that says they are advice and the task, its rules and
  its output format win. Nothing in the task is rewritten. At most 2,000 characters per task.
- **Costs** one call per crew run (a flow that runs two crews pays twice): purpose `crew.prompt_review`
  (`news.crew.prompt_review` from a content flow), agent `prompt_reviewer`, counted in the run's tokens, cost and
  `CREW_MAX_TOKENS_PER_RUN`, on LiteLLM's budgets. The notes are in the run's log (never in Loki), the call in its
  transcripts.
- **Fails open:** an unknown alias, an unusable answer or no answer within `SEO_LLM_TIMEOUT_SECONDS` logs a warning and
  the crew runs as written. A budget refusal stops the run, as for any call. It is outside `CREW_TIMEOUT_SECONDS`.
- **Not reviewed:** model calls made outside a crew (Ask the Blog, classifiers, the vision check).
- A Test run includes the review when it is on. The usage `prompt_version` of the agents' calls does not change with it;
  whether a run was reviewed shows in its log and calls.

## Tools (read-only allowlist)

`ALLOWED_TOOLS = {read_article, vector_search, gsc_queries_for_topic, gsc_queries_for_page, style_guide, fetch_allowlisted_docs}`.
`build_tools` refuses anything else; a test asserts the exact sets per agent. No shell, arbitrary HTTP, code execution or
database write. The one write in the system (create/update a draft) is a flow step, never an agent.

| Tool | Does | Through |
|---|---|---|
| `read_article` | one published article by path or id | web callback `/articles/read` (published only) |
| `vector_search` | semantic search over published chunks | `app/services/content.search` (the same function the public MCP uses) |
| `gsc_queries_for_topic` | 28-day aggregated queries containing the topic words | web callback `/gsc/queries`, personal-data-looking queries removed |
| `gsc_queries_for_page` | the same for the article being optimised (bound per run; an agent cannot ask about another page) | web callback |
| `style_guide` | the site's style guide | sent with the article context or brief |
| `fetch_allowlisted_docs` | official documentation | checked in Python (https, default port, no credentials, no IP literal, allowlisted host), then fetched by the web app's SSRF-safe fetcher (DNS resolved inside the socket, private ranges refused, redirects re-checked). The web app sends 300,000 characters from the page's `<main>` (else `<article>`) element, so a long sidebar cannot push the content out; the agent returns that element's text, at most 12,000 characters. A cut page ends with the anchors of its later sections, and `url#anchor` reads from that section (the fragment is never sent). A short page (a "moved" notice) ends with its links |

Docs allowlist (`SEO_AGENT_DOCS_ALLOWLIST`, read by both services; a host or its subdomains): the default is the list of
official documentation sites in `seo-agent/app/config.py` (`DEFAULT_DOCS_ALLOWLIST`), mirrored in
`src/lib/seo-agent/config.ts`; a test keeps the two equal. It covers the tools the site writes about
(Kubernetes, Helm, Docker, Istio, Kong, Argo CD, Karpenter, KEDA, Velero, Cilium, Linkerd, Prometheus, Grafana,
OpenTelemetry, AWS, Google Cloud, Azure, Terraform, Ansible, GitHub, GitLab, Cloudflare, PostgreSQL, Redis, Next.js,
React, Node.js, Go, Python, FastAPI, Pydantic, CrewAI, LangChain, Claude, MCP) and Linux itself: the man-pages
project (man7.org), systemd (www.freedesktop.org, systemd.io), the kernel (docs.kernel.org) and GNU manuals such as
GRUB (www.gnu.org). Forums, blogs and code hosts are not on it.

Adding sites (D-145): `SEO_AGENT_DOCS_ALLOWLIST` and Settings → Agent limits → "Extra documentation sites agents may
read" **add** hosts to the built-in list (they used to replace it). The web app's fetcher allows the same hosts: it asks
the agent for the saved ones at most every 30 seconds (`src/lib/seo-agent/docs-hosts.ts`). When the crew is refused a
site, new_article_flow logs which (`draft_no_sources`, even when other pages were fetched) and adds one warning per site
to the draft ("Documentation not read: docs.vllm.ai"). A timeout, 429 or 5xx is not kept for the run, so fetching the
same URL again really retries it.

## Optimization Crew (existing articles)

| Agent | Job | Tools |
|---|---|---|
| SEO analyst | Turn the evidence (GSC queries, CTR gap against the site's curve, decay) into a short problem statement | gsc_queries_for_page, read_article |
| Editor | A **minimal** change set (title, meta, headings, paragraph edits, alt text, FAQ paragraphs) in the site's style; never links | read_article, style_guide |
| Technical reviewer | Check every changed command, version and claim against official docs; unsourced → `needs_fact_check` | fetch_allowlisted_docs |

Output: `OptimizationResult` = `problem_statement` + `change_set` (the v2 `ModelChangeSet`: type, block_id, before, after,
rationale, evidence_ref, source_urls) + `needs_fact_check[]`. The change set goes through v2's `toChanges` and
`validateChangeSet`, so the existing diff view works unchanged; the fact-check items become flags. If the reviewer
doesn't finish, the editor's change set is used with an "unreviewed" flag on every change (and approval needs a human
look anyway).

## Editorial Crew (new articles)

| Agent | Job | Tools |
|---|---|---|
| Researcher (Sonnet, ≤ 10 turns) | Related site articles and the specific official doc pages per outline section; exact commands, versions, limits; names the sections it found no source for; lists every source URL | vector_search, read_article, fetch_allowlisted_docs |
| Technical writer (Opus) | Full MDX draft per STYLE_GUIDE.md from the research and the author's first-hand notes, to the brief's reading time (or 1,500–2,500 words), minimal working code | read_article |
| Technical reviewer (Opus) | Commands, flags, versions against the sources; unsourced → `needs_fact_check`; corrects without shortening | fetch_allowlisted_docs |
| SEO editor | Title ≤ 60, meta 120–155, an optional `seo_title` ≤ 60 when the title is longer, heading plan for the target queries, ≤ 3 internal links to existing paths, **metadata JSON only** (`SeoMetadata`, no body) | gsc_queries_for_topic, vector_search |

Output: `NewArticleDraft` (title, slug_suggestion, meta_description, seo_title, outline, body_mdx, code_blocks, sources[],
fact_check_flags[], internal_links[], incomplete, incomplete_reason), **assembled in code** (prompt `seo-crew-v4`):
`body_mdx` is the technical reviewer's corrected body (everything before its `NEEDS_FACT_CHECK:` line), `code_blocks`
are extracted from it, the reviewer's `NEEDS_FACT_CHECK` items join the editor's `fact_check_flags`, and the rest is the
SEO editor's metadata. The editor never re-emits the body, so a long article cannot be truncated inside its JSON and no
rewrite can slip in after the technical review (a body it emits anyway is ignored). Without a reviewed body the writer's
body is kept, flagged "technical review did not finish", and the draft is incomplete. A cited source the crew never
retrieved during the run is flagged automatically (a cited `url#section` counts as its retrieved page).
`seo_title` is a field of the code-owned `SeoMetadata` schema (its description reaches the SEO editor through the
output schema CrewAI adds to the task; the editable instructions, `default_hash` and `crewconfig/` are unchanged). It is
dropped when empty, equal to the title or outside the post's 10–110 characters; the web app flags one over 60 or one
another published article already shows, and writes it to `post.seoTitle` (calendar hand-off or approval) only when the
post has no SEO title, so an editor's value is never replaced.
When the crew stops after the technical review (a limit in the SEO editor step, or an editor answer that does not
match the schema; prompt `seo-crew-v7`), one call without tools writes the title and meta description from the brief
and the body's headings and opening; the outline is the body's H2s and the sources are the pages retrieved during the
run. That call is outside `CREW_MAX_TOKENS_PER_RUN` (about 2,500 tokens in, at most 1,024 out) and counted on the run.
The draft stays incomplete (no internal links, no SEO editor check), with a reason that says so; if the call fails, the
draft keeps an empty meta description as before.
Notes for the editor never stay in the body (prompt `seo-crew-v6`): bodies render as plain Markdown, where a
`{/* … */}` comment or `<Todo>` text is printed on the page. The writer and reviewer list them under `NEEDS_FACT_CHECK`,
and `extract_editor_notes` moves any left in the body (MDX/HTML comments, `<Todo>`, never inside code) into
`fact_check_flags` as "Note left in the draft", one per numbered item, at most 10.

**Brief inputs (v4 prompt).** Besides title, gap, audience, intent, outline, queries, code examples and internal links,
the crew now reads the item's diagrams, reading time and notes, plus two server-side additions:

- `authorNotes` ("First-hand notes" on the calendar item, ≤ 6,000 characters): what the author built, ran, measured or
  decided. The researcher, writer and reviewer get it as the data block `author_first_hand_notes`. It is the only
  material the writer may use without a research source, written in the first person; the reviewer keeps it unless a
  source contradicts it.
- `examples`: up to two published blog articles (newest in the item's category first; members-only and noindex
  excluded; 12,000 characters each), added by the web app's `/calendar/{id}/brief`. Only the writer gets them, as
  examples of voice, depth and structure; it is told to take no facts or sentences from them.

**Feedback (both crews):** a regenerate's reviewer feedback and the validator's errors from the automatic retry are kept
apart (`feedback`, `validator_feedback` in the flow state) and both reach the prompt, so a validator retry never drops
what the reviewer asked for. Feedback from a run started through the admin MCP (`triggered_by="mcp"`) is untrusted: it
goes in a `<data name="api_feedback">` block framed as suggestions, never as instructions.

## Report Crew

One agent (`SEO report writer`, `SEO_CLASSIFY_MODEL`) writes a 120–250-word weekly/monthly briefing from **pre-computed**
numbers. It cannot compute or change metrics. `facts()` turns the report payload (v1 `buildReport`) into labelled,
pre-formatted figures; the agent may only copy them. `check_numbers()` then extracts every number in the text and
requires each to equal a fact at the precision written ("14%" matches 14.1 %, "18%" doesn't; ISO dates must be period
dates). **Any mismatch fails the report**: the narrative isn't stored or sent, the run is `failed`
(`report_mismatch`), and the numbers-only PDF is still saved.

## Promotion Crew

Two single-agent crews in `app/crews/promotion.py`, both **without tools** (nothing to fetch, post or write with) and
with a 6,000-token output cap. Usage purpose `crew` (the monthly budget applies). See [PROMOTION.md](PROMOTION.md).

| Agent | Job | Input | Output |
|---|---|---|---|
| Promotion copywriter | One post per requested channel for a published article, first person, only what the article says, the tagged link exactly as given | the article (title, description, opening text, top queries) and the channels to draft (guidance, length limit, link, thread titles) from the web app | `PromoPosts` (channel, title, body, notes) |
| Content strategist | Article ideas that have an audience, each citing evidence copied from the signals | Search Console topics and queries, fetched Reddit threads, covered and planned titles | `ContentIdeas` (title, angle, outline, target_query, channels, evidence) |

Which channels to draft, their scores and links are decided by the web app's deterministic code before the crew runs.
After it, `clean_posts` keeps one post per requested channel and `clean_ideas` drops ideas without evidence (both clamp
sizes to what the web app accepts); the web app then checks each draft and verifies each idea's evidence against its
own data. Output that does not match the schema is `incomplete`, with nothing saved for that article.

## Internal linking (no crew)

Enforced in code by v2's deterministic planner, fed with pgvector + shared-query relevance (INTERNAL_LINKING.md): ≤ 3
new links per article per draft, ≤ 1 internal link per 250 words, one link per target, nothing in headings, code,
captions or the first sentence, ≥ 100 words between new links, ≤ 5 new inbound links per target per weekly run,
anchors from existing text and varied, never a redirect, `noindex` or 404 target.

## Specialized agents in three logical crews (D-175)

`seo-agent/app/agents/`: seven agents that workflows call one at a time with `run_agent`. A crew here is a grouping,
not a service and not a pipeline: a workflow runs only the agent it needs and chains agents itself. Ranking,
scheduling, database writes and publishing stay in the workflows' deterministic code. These agents only read and judge.
The workflow phases call them: the Visual Auditor and the Editorial Quality Reviewer run in `visual_auditor_flow` and
`editorial_quality_flow` (D-180, `app/flows/quality.py`, one quality check run each; they catch a budget refusal and
report it as unverified instead of pausing). `seo_strategist_flow` and `content_performance_audit_flow` (D-182,
[PERFORMANCE_INTELLIGENCE.md](PERFORMANCE_INTELLIGENCE.md)) run the SEO Strategist and the Content Performance Analyst.

| Crew | Agent (key) | Tier | Tools |
|---|---|---|---|
| Editorial Intelligence (`editorial_intelligence`) | Editorial Researcher (`researcher`) | `cms-primary` | vector_search, read_article, fetch_allowlisted_docs, gsc_queries_for_topic |
| | Editorial Strategist (`strategist`) | `cms-primary` | vector_search, read_article, gsc_queries_for_topic, fetch_allowlisted_docs |
| | Content Writer (`writer`) | `cms-primary` | read_article, style_guide |
| | SEO Strategist (`seo_strategist`) | `cms-fast` | gsc_queries_for_topic, vector_search |
| | Editorial Quality Reviewer (`quality_reviewer`) | `cms-primary` | fetch_allowlisted_docs, read_article, style_guide |
| Visual Quality (`visual_quality`) | Visual Auditor (`visual_auditor`) | `cms-vision` | none: the images come with the input |
| Performance Intelligence (`performance_intelligence`) | Content Performance Analyst (`performance_analyst`) | `cms-fast` | gsc_queries_for_page, read_article |

- **Direction: replace** (owner, 2026-12-06). These agents become the editorial agents. Each workflow phase that
  moves a job to them switches its flow over and retires the older agent (`editorial.*`, `planning.planner`,
  `topic_validation.reviewer`) in the same phase, so only one path is ever live.
- **Definition** (`catalogue.py`): each agent has a role, goal, backstory, responsibilities, tier, read-only tools from
  the allowlist, input and output schemas (`schemas.py`), its task and a deterministic post-processing step. Its key
  for skills, `SEO_CREW_MODELS` and the per-agent settings is `<crew>.<agent>`, e.g. `editorial_intelligence.strategist`.
  The crew keys are new, so skills written for the older crews (`editorial.writer`) never reach these agents.
- **Task variants** (D-182, `agents/performance.py`): a flow may give an agent a different job with
  `dataclasses.replace` of its catalogue spec (task, schemas, tools, tier) and pass the spec to `run_agent`. The
  agent's key stays the same, so its skills, `SEO_CREW_MODELS` entry, per-agent settings and metrics are the agent's.
  The SEO Strategist runs site-wide strategy on `cms-primary`. The Content Performance Analyst classifies on `cms-fast`
  without tools and analyses one article in depth on `cms-primary`.
- **Running** (`runner.py`): `await run_agent("strategist", StrategistInput(...), AgentDeps(settings, llm, web,
  retriever))`. A crew agent is one CrewAI agent on one task through `crews/common.py` (LiteLLM adapter, tool
  allowlist, skills, token cap, wall clock, cancellation, spans, metrics). The Visual Auditor is one structured LiteLLM
  call with the images, because a CrewAI agent cannot send images.
- **Model tiers** (`aliases.py`): `cms-primary`, `cms-fast` and `cms-vision` are logical roles, not LiteLLM models.
  By default they resolve to the aliases the service already uses (owner, 2026-12-06): primary and vision →
  `LITELLM_MODEL`, fast → `LITELLM_MODEL_FAST`, so nothing has to be added in LiteLLM. Which alias is asked for:
  `run_agent(model=...)`, then `SEO_CREW_MODELS`, then `CMS_MODEL_PRIMARY` / `CMS_MODEL_FAST` / `CMS_MODEL_VISION`
  (empty by default), then the service's alias. No provider or model name is in the code.
- **Schemas**: inputs refuse unknown fields; outputs accept a partial answer (every field has a default, scores are
  clamped to 0–1, an unknown verdict becomes the cautious one: `held`, `revise`, `fix`, `unknown`).
- **Post-processing**: the strategist returns exactly one decision per input topic (a skipped topic is `held`), and the
  researcher and strategist keep only sources they were given or actually fetched. The SEO strategist links only to
  existing paths. A review with a blocker cannot approve. The Visual Auditor returns one audit per image.
- **Timeouts and retries**: each attempt is bounded by `CMS_AGENT_TIMEOUTS` `{"<crew>.<agent>": seconds}`, else
  `CREW_TIMEOUT_SECONDS`. A transient failure (timeout, rate limit, LiteLLM unavailable, an answer that misses the
  schema) is retried `CMS_AGENT_RETRIES` times (0–5, else 1), with backoff.
- **Errors**: `AgentResult(status="failed", error=AgentError(code, message, retryable))`, never an exception. Codes:
  timeout, rate_limited, unavailable, invalid_output, truncated, refusal, token_cap, model_access, auth, bad_request,
  not_configured, tool_error, bad_input, internal. A LiteLLM budget refusal raises `AgentBudgetExceeded` (a
  `BudgetExceeded`: the flow pauses), and cancellation propagates.
- **Execution metadata** (`AgentResult.metadata`): execution_id, run_id, crew, agent, alias and the models LiteLLM
  answered with, attempts, duration, input, output and cache tokens, cost (LiteLLM's), tool calls and skills. The same
  numbers are on the `agent.<crew>.<agent>` span, the `agent_finished` log line and `seo_agent_runs_total` /
  `seo_agent_duration_seconds`.
- **Langfuse** (`app/langfuse.py`, off unless `LANGFUSE_HOST`, `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are
  set): each agent execution and everything under it (crew, task and tool spans, each LiteLLM call as a generation) also
  goes to Langfuse's OTLP endpoint, with the agent span as the trace root and the flow run as the session. Metadata
  only: no prompt, answer or article text. Jaeger keeps getting every span unchanged.
- **Tests**: `tests/test_agents.py` (catalogue, aliases, real CrewAI agents, schemas, post-processing),
  `tests/test_agents_runner.py` (CrewAI runs with real tool calls, LiteLLM through a mocked gateway, timeouts, retries,
  errors, metadata, logs) and `tests/test_langfuse.py`.

## Tests (no API calls)

`tests/test_crews.py` runs the real CrewAI crews with a deterministic model (scripted ReAct turns, real tool calls through
the fake web app): schema validation, cited-but-unretrieved sources, token cap → incomplete, wall-clock timeout →
incomplete, budget → re-raised, agents' tools and guardrails as built, per-agent models, the Optimization Crew end to end
in its flow, injected instructions in article text changing nothing, the number check, and the Report Crew on the cheap
model. `tests/test_promotion.py`: the two promotion flows with a fake crew (drafts saved for review, nothing
published, switched off, budget pause, ideas kept only with verified evidence), the crew's output handling, and the
Promotion Crew with the deterministic model.
