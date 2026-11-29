-- Manual rollback of 0048_flow_run_pods.sql (never applied automatically). First set FLOW_EXECUTION=local on the SEO
-- agent and let the runs that have pods finish.
DROP INDEX IF EXISTS "seo_flow_runs_idempotency";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_flow_runs_pod_metrics";--> statement-breakpoint
ALTER TABLE "seo_flow_runs" DROP COLUMN IF EXISTS "executor", DROP COLUMN IF EXISTS "parent_run_id", DROP COLUMN IF EXISTS "idempotency_key", DROP COLUMN IF EXISTS "definition", DROP COLUMN IF EXISTS "pod_metrics";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0048_flow_run_pods.sql';
