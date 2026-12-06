-- D-176 (docs/seo/EXECUTION.md "Workflows"): seo_flow_runs becomes the workflow engine's execution record. Written by
-- the SEO agent (seo-agent/app/runs.py, app/workflows/, app/execution/), which uses these columns only once they exist.
--   workflow_version   the version of the workflow definition the run followed
--   attempt            the attempt running now (1 = the first); max_attempts: how many it may have, fixed when recorded
--   next_attempt_at    when a retrying run's next attempt is due (exponential backoff)
--   running_at         when the run first began running; claimed_at: when its current attempt did
--   error_type         error | outcome | timeout | lost | cancelled | budget | output (how it ended without succeeding)
--   attempts           the earlier attempts: [{attempt, status, error_type, error, step, started_at, ended_at, tokens, cost_usd}]
--   article_ids, topic_ids, calendar_ids  the articles, topic candidates (seo_topic_candidates) and editorial calendar
--                      items (seo_editorial_calendar) the run concerns: discovery and validation know candidates, drafting,
--                      images and publishing know calendar items; a flow that knows both records both
--   trigger_run_id     the run whose end started this one (an event trigger), or that a person retried. Not parent_run_id
--                      (0048): that is the running run whose step started this one and waits for it
--   events_pending     its end is recorded but the workflows waiting for it are not all started yet
-- New statuses: retrying (waiting for its next attempt; still holds its flow + target) and timed_out. New trigger: event.
-- Additive apart from the two CHECK constraints and the one-active index, which gain values.
-- Rollback: src/db/rollback/0074_workflow_engine.down.sql (manual).
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "workflow_version" text;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "attempt" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "max_attempts" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "running_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "error_type" text;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "attempts" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "article_ids" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "topic_ids" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "calendar_ids" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "trigger_run_id" uuid;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD COLUMN IF NOT EXISTS "events_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" DROP CONSTRAINT IF EXISTS "seo_flow_runs_status_check";--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD CONSTRAINT "seo_flow_runs_status_check"
  CHECK ("status" IN ('queued', 'running', 'retrying', 'succeeded', 'failed', 'timed_out', 'cancelled', 'paused_budget')) NOT VALID;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" VALIDATE CONSTRAINT "seo_flow_runs_status_check";--> statement-breakpoint
ALTER TABLE "seo_flow_runs" DROP CONSTRAINT IF EXISTS "seo_flow_runs_triggered_by_check";--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD CONSTRAINT "seo_flow_runs_triggered_by_check"
  CHECK ("triggered_by" IN ('cron', 'manual', 'approval', 'flow', 'mcp', 'event')) NOT VALID;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" VALIDATE CONSTRAINT "seo_flow_runs_triggered_by_check";--> statement-breakpoint
-- One active run per flow + target now counts a run waiting to retry (replaced in this transaction: never missing).
DROP INDEX IF EXISTS "seo_flow_runs_one_active";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_flow_runs_one_active" ON "seo_flow_runs" ("flow_name", "target_id") WHERE "status" IN ('queued', 'running', 'retrying');--> statement-breakpoint
-- 0036's numbering trigger skips the number of an insert the index above will refuse: it must count retrying too.
CREATE OR REPLACE FUNCTION "seo_flow_run_number"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW."run_number" IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW."status" IN ('queued', 'running', 'retrying') AND EXISTS (
    SELECT 1 FROM "seo_flow_runs" WHERE "flow_name" = NEW."flow_name" AND "target_id" = NEW."target_id" AND "status" IN ('queued', 'running', 'retrying')
  ) THEN
    RETURN NEW;
  END IF;
  INSERT INTO "seo_flow_run_counters" AS c ("flow_name", "last_number") VALUES (NEW."flow_name", 1)
  ON CONFLICT ("flow_name") DO UPDATE SET "last_number" = c."last_number" + 1
  RETURNING c."last_number" INTO NEW."run_number";
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_flow_runs_retry_due" ON "seo_flow_runs" ("next_attempt_at") WHERE "status" = 'retrying';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_flow_runs_events_pending" ON "seo_flow_runs" ("finished_at") WHERE "events_pending";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_flow_runs_trigger_run" ON "seo_flow_runs" ("trigger_run_id") WHERE "trigger_run_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_flow_runs_correlation" ON "seo_flow_runs" ("correlation_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_flow_runs_article_ids" ON "seo_flow_runs" USING gin ("article_ids");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_flow_runs_topic_ids" ON "seo_flow_runs" USING gin ("topic_ids");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_flow_runs_calendar_ids" ON "seo_flow_runs" USING gin ("calendar_ids");
