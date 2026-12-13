## D-170 Every SEO job runs as a CrewAI flow run, with the job's log lines in the run log and one trace (2026-12-05)

- **Why.** The owner (2026-12-05, after the first DataForSEO runs): "all jobs should run on crewai sitewide with logs
  and tracings". Until now only three SEO jobs (Search Console sync, GA4 sync, technical audit) and the flow-owned ones
  ran through CrewAI; the other eleven ran in the web worker's queue, visible only as a `seo_sync_jobs` row and stdout,
  in a trace of their own.
- **What.** This is the first step: the SEO jobs (`seo_sync_jobs`). The rest of the site's queued work (search
  submissions, RAG sync, report e-mail, alt text, content export, the backfills) follows in its own pull request.
  - Each SEO job has its own flow (`seo-agent/app/flows/jobs.py`, built by `_job_flow` like the first three):
    recommendations_flow, keywords_refresh_flow, outcomes_flow, retention_flow, drafts_digest_flow, auto_links_flow,
    link_check_flow, dataforseo_keywords_flow, serp_ranks_flow, backlinks_flow, ai_visibility_flow. Two steps: run_job
    (`POST /internal/seo-agent/jobs/run`, the web app runs `runSeoJob` as before: lease, row, metrics) and
    record_stats. **No model is called by the flows**; a job that calls a model itself (AI visibility, the optional
    recommendation suggestions) still does so in the web app. Every one is schedulable, listed and counted.
  - Who starts them (`src/lib/seo-intel/job-flows.ts` `startSeoJob`): while the agent is on, the web app's scheduler
    (`seoTick`) starts each due slot's flow from the owner's SEO settings, with `seo:<type>:<slot>` as the agent's
    Idempotency-Key (the same run comes back for the same slot, finished or not); Run now buttons (technical scan,
    recommendations, DataForSEO, broken links, AI visibility, sync now) start the flow and link to the run; the agent's
    own stale-data Search Console sync goes through gsc_sync_flow. The job types with built-in flow schedules
    (`FLOW_OWNED_JOBS`) keep those. No new schedule rows: the times stay the owner's SEO settings (no preset values).
  - **Nothing runs outside CrewAI when the agent does not answer**: the button says why, the scheduler logs it and asks
    again on the next tick. X topic spikes lost its fallback to the worker for the same reason. Without the agent
    (legacy mode) the worker's queue runs them all, as before.
  - Logs: the web app keeps the log lines a job writes while it runs (`captureLogs` in `src/lib/log.ts`,
    AsyncLocalStorage, at most 200 lines of flat, short fields) and `/jobs/run` returns them; the flow writes each into
    the run log at its own level ("web app: …"). Every call the agent makes inside a run carries `X-Flow-Run-Id`; the
    job row keeps it (`seo_sync_jobs.detail.flowRunId`) and the "seo job finished" log line says it.
  - Tracing: a scheduled or manual start is a span (`seo.job.start <type>`) whose traceparent the kickoff carries
    (D-147), so the run, in its own pod, continues it; the callback is already a span of the run's trace; the job is now
    a span of its own (`seo.job <type>`, with status, rows and error type). One trace from the button or the tick to
    the job's last write.
- **Not changed.** What each job does, its settings, lease, row, metrics and alerts; the queue and legacy mode; the
  flow-owned job types and their schedules; who may start a flow (`check_kickoff`).
