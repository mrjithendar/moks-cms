-- D-114 (docs/seo/EXECUTION.md): each flow run can execute in a Kubernetes pod of its own. Written by the SEO agent
-- (seo-agent/app/runs.py, app/execution/); nothing changes for runs that execute in the service. Additive only, and
-- numbered after 0046 so it can be released before or after it.
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "executor" text;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "parent_run_id" uuid;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "idempotency_key" text;--> statement-breakpoint
-- What the run was made of: the release, the crew versions and the custom flow version it used.
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "definition" jsonb;--> statement-breakpoint
-- A finished pod's metric counts, until the execution manager has added them to its own (then null again).
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "pod_metrics" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_flow_runs_idempotency" ON "seo_flow_runs" ("flow_name", "idempotency_key") WHERE "idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_flow_runs_pod_metrics" ON "seo_flow_runs" ("run_id") WHERE "pod_metrics" IS NOT NULL;
