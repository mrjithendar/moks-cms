-- D-184 (docs/seo/EXECUTION.md "Step idempotency"): the SEO agent's callbacks that carry an Idempotency-Key are done
-- once. The first request with a key on a route does the work and its answer is kept; a later request with the same key
-- (a retried attempt of the same run, a retried HTTP call) gets that answer back without doing the work again.
-- Written by the web app only (src/lib/seo-agent/idempotency.ts); the agent never reads it.
--   route         the callback's route pattern ("POST /reports/:id/notify"); key: the Idempotency-Key header
--   request_hash  sha256 of method, path and body (a different request under the same key is logged, then answered the same)
--   status        in_progress while the first request runs (a second one is told to wait); done once its 2xx answer is kept
--   run_id        the flow run that asked (X-Flow-Run-Id), for the run page and for clean-up
-- Removed with the run history's log lines (Run history → log retention), by the retention job.
-- Rollback: src/db/rollback/0081_callback_idempotency.down.sql (manual).
CREATE TABLE IF NOT EXISTS "seo_callback_requests" (
	"route" text NOT NULL,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL CHECK ("status" IN ('in_progress', 'done')),
	"response_status" integer,
	"response" jsonb,
	"run_id" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	PRIMARY KEY ("route", "key")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_callback_requests_started_idx" ON "seo_callback_requests" ("started_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_callback_requests_run_idx" ON "seo_callback_requests" ("run_id") WHERE "run_id" IS NOT NULL;
