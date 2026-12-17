## D-410 One lineage per article across agents, with immutable prompt, skill and model references per stage (KAN-205, 2026-12-17)

- **Why.** Phase 26 of the Lab plan (KAN-188). Before this, a run was one trace (D-176 flow runs and steps, the
  seo-agent's OpenTelemetry spans, `seo_agent_executions` per crew, the LLM ledger and D-394's run cost), but nothing
  tied the runs of one article together: the discovery, research, writing, Lab verification, publishing and
  re-verification runs each had their own run id and trace, the Lab Job and its callback did not say which article
  they served, and nothing recorded which prompt revision, skill versions, models and configuration a given draft was
  written with. A changed prompt left no way to tell what an earlier revision had used.
- **Decision.**
  1. **Lineage ids.** Six stable ids follow an article through every agent: `article_id` (the post), `revision_id`
     (the draft), `calendar_id`, `run_id`, `stage` (the flow step) and `attempt` (D-176's run attempt). They travel as
     W3C baggage members `moks.lineage.<field>=<id>` beside the W3C `traceparent`, on the web app's kickoff, the
     agent's callbacks to the web app, the Lab Job (`BAGGAGE` environment variable) and its callback, and the Lab
     research and verify requests; LiteLLM gets them as `lineage_<field>` metadata. Only id-shaped values are sent
     (`[A-Za-z0-9][A-Za-z0-9._:-]{0,79}`, never anything that looks like a credential); anything else is dropped, so
     baggage cannot carry text. Span attributes use the same `moks.lineage.*` names.
  2. **Stage record.** When a flow step ends, whatever the outcome, the agent writes one row to
     `seo_stage_executions` (migration 0121): the lineage ids, trace and correlation ids, status and error type, the
     prompt references (version and sha256 of each system prompt used, never its text), skill references
     (name, version, sha256), the models LiteLLM answered with and the aliases asked for, the sha256 of the canonical
     JSON of the stage's effective configuration (sorted keys, secret-named keys removed), the Lab recipe digest where
     known, tokens, calls, cost and `cost_source`. `(run_id, stage, attempt)` is unique and the write is
     `on conflict do nothing`, so a replayed write adds nothing; a retried stage is a new attempt row with the same
     lineage. A trigger refuses every UPDATE: a prompt or skill change makes new rows and the earlier revision keeps
     its references. A failed write is logged and never fails the stage.
  3. **Cost.** `cost_source` is `litellm_header` when every call was priced by LiteLLM's response header, `estimated`
     when another reporter gave the figure, and `unknown` when any call had no figure or there were no calls; a missing
     figure is never invented. D-394's run cost rule is unchanged; the stage rows of a run add up to it, and the same
     (run, stage, attempt) is never counted twice.
  4. **Timeline.** Each run on the Calendar item's timeline gets an expandable "Stage details" part: stage and attempt,
     status, models, prompt and configuration digests (first 12 characters), skills, tokens, cost with its source,
     duration and trace. Missing data is said plainly ("no stage details recorded for this run", "cost source
     unknown", "no trace recorded"). Trace ids and links are shown only to a real admin (role admin, not the demo
     account); others see "trace recorded". A link is built only from `TRACE_UI_URL` (https, no credentials, query
     or fragment) as `<base>/trace/<trace id>`.
  5. **Redaction.** With export on, a redacting exporter (seo-agent) and span processor (web app) drop prompt,
     completion, message, body and similar content attributes from every span and mask credentials in the rest; a span
     the seo-agent exporter cannot redact is dropped, not exported. Stage rows hold digests, never text.
  6. **Metrics rule.** Lineage ids never become metric labels (one series per article or run would grow without
     bound); they stay in traces, baggage and the stage table. Tests scan both sides' metric definitions for them.
  7. **Flags and rollback.** `LINEAGE_EXPORT_ENABLED` (default off) turns on the span attributes, the baggage on
     outbound calls, the LiteLLM metadata, the Lab Job `BAGGAGE` and the redacting exporter. `EDITORIAL_TIMELINE_STAGE_DETAILS`
     (default on, `false` hides it) controls the timeline part. Each can be switched off alone. Stage rows are written
     whenever the table exists (like `seo_agent_executions`). Rollback `src/db/rollback/0121_stage_executions.down.sql`
     drops the table only; runs, run ids, steps, calls and costs are kept, and the timeline then shows no stage details.
     Nothing here publishes, schedules or changes a queued job, a live post or a publishing setting.
- **Needs.** `seo-agent/scripts/db-role.sql` grants the agent role INSERT on the new table; apply it with the
  migration. Not yet wired: the Lab recipe digest from the Lab planner (`tally_recipe`) and estimated cost from Lab
  research (`tally_estimated`, booked in the service process); the agent derives lineage from the run's state rather
  than from incoming baggage.
