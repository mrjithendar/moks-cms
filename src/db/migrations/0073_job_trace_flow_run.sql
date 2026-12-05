-- D-171 (docs/seo/DECISIONS.md): queued jobs run through CrewAI flows, with one trace.
-- job.traceparent: the W3C traceparent of the request or run that queued the job, so the job's span continues (or, in
-- a flow run, links to) that trace. job.flow_run_id: the CrewAI run that ran the job's last attempt.
-- Rollback: src/db/rollback/0073_job_trace_flow_run.down.sql (manual).
ALTER TABLE "job" ADD COLUMN IF NOT EXISTS "traceparent" text;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN IF NOT EXISTS "flow_run_id" uuid;
