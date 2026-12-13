## D-183 Editorial admin: workflows board, agents and their executions, registry skills managed in the admin (Phase 10, 2026-12-06)

- **Why.** The owner's Phase 10 brief: centralised monitoring of the editorial workflows with Run, Retry and Cancel;
  crew and agent management with execution history, errors, tokens and cost; a Skills page for the ten registry skills
  (enable/disable, assign to agents, inspect, test, history) without editing skill code from the admin; RBAC on all of
  it. This decision is the part that needs only Phases 2–4 (merged); the calendar lifecycle columns, the cross-item
  Quality page and the SEO & performance views read Phases 5–9 and follow once those merge.
- **One execution row per agent execution (migration 0080, `seo_agent_executions`).** `run_agent` already built an
  `ExecutionMetadata` (D-175) but only logged it, and `seo_llm_usage` has no execution id, status or error. The agent
  writes one row at the end of every execution, completed or not (`app/agents/executions.py`): ids, crew and agent,
  status (completed, failed, budget), error code and message (500 characters, one line), attempts, model alias and the
  models that answered, calls, tokens, cost, tool names, skills (`name@version`), trace id, times. No prompt, input or
  output text: those stay in the run's transcripts under their retention. Rows are kept like runs. The write never
  fails or delays the execution (5 s cap); the agent records nothing until the table exists (one warning), since the
  web app may deploy later. The role gets `INSERT` only: the insert uses `on conflict do nothing` without a conflict
  target, which needs no `SELECT`.
- **Skill assignments: the database wins over the YAML (owner, 2026-12-06).** Asked, the owner chose admin changes in
  the database, audited, winning over `skill_assignments.yaml`, with "Reset to Git default". `crew_skill_assignments`
  (agent-owned, created at start-up like the other registry tables) holds only differences from the file; setting an
  agent back to the file deletes its row. At run time a changed agent gets its own profile and `<crew>.*` binds are
  spelled out, so nothing else changes. Requirements and the per-agent limits are checked on every change (422).
  Reads are fail-closed like the activation states.
- **Skill text is never edited in the admin.** The page enables, assigns, previews and tests; the text stays package
  files in the image, locked by hash (D-177). There is no endpoint that writes a skill's text or code.
- **Testing a skill is a flow run, not a new service.** `skill_test_flow` runs one agent once with the skill forced for
  that run only (a context variable read by the registry's planner), on an admin-typed input validated against the
  agent's input model. Admin-only (`MANUAL_ONLY`), one per skill at a time, saves nothing; the result and whether the
  skill reached the agent are in the run. Preview is a planner call without a model call.
- **`GET /agents`.** The crews and agents as code defines them, with this deployment's alias and where it comes from
  (`SEO_CREW_MODELS`, `CMS_MODEL_*`, or the service default), limits, input/output schemas and effective skills. An
  agent's definition and model are not editable in the admin: code and deployment settings, reviewed.
- **Workflows board (`/admin/crewai/workflows`).** The ten editorial workflows of the plan, by stage, read from
  `seo_flow_runs` (the one execution record, D-176): last run, next run (schedules, or a retry's next attempt), who or
  what started it, duration, attempts, triggers and retry policy (from `GET /workflows`), the last error, 7-day runs,
  failures, retries and cost, the last ten runs. A workflow the running agent does not define shows as "not on this
  agent", never as an error, so this page can ship before Phases 5–9.
- **Retry from the console** now covers failed, timed-out and cancelled runs, through the agent's own retry (a new run
  with the same inputs, linked by `trigger_run_id`; retrying twice opens the same run). The console's start rules apply
  as for Re-run; a flow newer than the console's list is left to the agent's `check_kickoff`. Retry and Cancel ask for
  confirmation.
- **RBAC.** Every new route is `seoRoute`: 401 without a session, 403 for authors, users and demo accounts, same-origin
  for changes, rate-limited, audit-logged (`seo.crewai.skill.*`, `seo.crewai.retry`). The 401/403 sweep test now covers
  every route under `/api/admin/editorial` and `/api/admin/crewai`, not only `/api/admin/seo`.
- **Rollback.** Revert the code, then `src/db/rollback/0080_agent_executions.down.sql` (manual) and, to drop the admin's
  assignment changes, `drop table crew_skill_assignments` (every agent returns to the YAML).
- **Not in this decision.** Calendar lifecycle columns, per-item runs on the Pipeline page, the cross-item Quality page
  and SEO & performance (Phases 5–9's data); retention for `seo_agent_executions`.
