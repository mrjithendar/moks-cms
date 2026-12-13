## D-171 The site's queued work runs in CrewAI flow runs, one flow per kind, each job in the trace that queued it (2026-12-05)

- **Why.** The second step of the owner's "all jobs should run on crewai sitewide with logs and tracings" (D-170 did the
  SEO jobs). The queue's other kinds still ran in the web worker's loops, logged only to stdout, each in a new trace
  unrelated to the request that queued it.
- **What.**
  - Seven queue flows (`seo-agent/app/flows/queue.py`, one class per kind like the job flows), with no model call:
    search_submission_flow (`seo_submit`), rag_sync_flow (`rag_sync`), report_data_flow (`report`), report_email_flow
    (`report_email`), alt_text_flow (`media_alt_text`), content_export_flow (`content_export`) and seo_backfill_flow
    (`seo`: the Search Console / GA4 backfill slices, and any SEO job queued while the agent was off). Registered,
    schedulable (the worker starts them with triggered_by cron), described and counted.
  - **One run drains a kind.** While the agent is on, the worker's tick no longer runs these kinds; it starts a kind's
    flow when one of its jobs is due and no run of that flow is queued or running (`src/lib/queue-flows.ts`
    `startQueueFlows`). The run calls `POST /internal/seo-agent/queue/<kind>/next` until the kind is empty (at most 50
    jobs or 25 minutes, then the next run takes the rest). Each call runs one job through `runDueJobs` with a limit of
    one, so claiming, attempt counting, lock renewal, retry with backoff and failure are exactly the worker's; the
    answer says what happened (done, back in the queue, failed for good, taken over), how many still wait, and the
    lines the job logged, which the run writes into its log. A burst (ten posts saved at once) is one run and one pod.
  - A failed call ends the drain and is never retried by the flow, so a job is never claimed twice for one call; the
    job keeps its lock in the web app and the worker hands it back when the lock runs out. A site restore pauses every
    queue flow (the callback answers empty with the reason), as it pauses the worker's loops.
  - Tracing: `enqueue` keeps the current traceparent on the job (migration 0073: `job.traceparent`). The job's span
    continues that trace when the worker runs it (legacy mode), so the request that queued the job and the job are one
    trace; inside a flow run's trace it links to it instead. `job.flow_run_id` names the run that ran the last attempt.
  - Correction of D-170's "nothing runs outside CrewAI when the agent does not answer": that holds while the agent's
    status check finds it. When the check finds no agent (`orchestrator()` = legacy), the site is in legacy mode and the
    worker runs the SEO jobs and these kinds itself, as before; a refused or failed kickoff to an agent that is found
    still runs nothing in the worker.
- **Not changed.** What each job does, its payload, dedupe key, attempts and backoff; the worker in legacy mode;
  site backups (backup_flow follows them, D-108; restores and verifications stay admin actions in the backup loop),
  image and video generation (their flows, D-112), the legacy-only kinds (seo_draft, seo_verify, indexnow), and the
  ticks that decide when work starts (publishing, practice sweeps, the editorial pipeline, watchdogs, retention): they
  stay in the worker, since a pod per 30-second tick would only add start-up time.
