-- Manual rollback of 0073_job_trace_flow_run.sql (D-171, never applied automatically). Roll the app back first.
ALTER TABLE "job" DROP COLUMN IF EXISTS "flow_run_id";--> statement-breakpoint
ALTER TABLE "job" DROP COLUMN IF EXISTS "traceparent";
