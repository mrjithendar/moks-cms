-- Rollback of 0074_workflow_engine.sql (manual). Run only with the SEO agent stopped or on a release before D-176.
-- Runs still retrying or timed out are first given the statuses the old CHECK allows; run events are dropped.
UPDATE "seo_flow_runs" SET "status" = 'failed', "finished_at" = coalesce("finished_at", now()) WHERE "status" IN ('retrying', 'timed_out');--> statement-breakpoint
UPDATE "seo_flow_runs" SET "triggered_by" = 'flow' WHERE "triggered_by" = 'event';--> statement-breakpoint
DROP INDEX IF EXISTS "seo_flow_runs_calendar_ids";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_flow_runs_topic_ids";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_flow_runs_article_ids";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_flow_runs_correlation";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_flow_runs_trigger_run";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_flow_runs_events_pending";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_flow_runs_retry_due";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_flow_runs_one_active";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_flow_runs_one_active" ON "seo_flow_runs" ("flow_name", "target_id") WHERE "status" IN ('queued', 'running');--> statement-breakpoint
ALTER TABLE "seo_flow_runs" DROP CONSTRAINT IF EXISTS "seo_flow_runs_triggered_by_check";--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD CONSTRAINT "seo_flow_runs_triggered_by_check" CHECK ("triggered_by" IN ('cron', 'manual', 'approval', 'flow', 'mcp'));--> statement-breakpoint
ALTER TABLE "seo_flow_runs" DROP CONSTRAINT IF EXISTS "seo_flow_runs_status_check";--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD CONSTRAINT "seo_flow_runs_status_check" CHECK ("status" IN ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'paused_budget'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION "seo_flow_run_number"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW."run_number" IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW."status" IN ('queued', 'running') AND EXISTS (
    SELECT 1 FROM "seo_flow_runs" WHERE "flow_name" = NEW."flow_name" AND "target_id" = NEW."target_id" AND "status" IN ('queued', 'running')
  ) THEN
    RETURN NEW;
  END IF;
  INSERT INTO "seo_flow_run_counters" AS c ("flow_name", "last_number") VALUES (NEW."flow_name", 1)
  ON CONFLICT ("flow_name") DO UPDATE SET "last_number" = c."last_number" + 1
  RETURNING c."last_number" INTO NEW."run_number";
  RETURN NEW;
END $$;--> statement-breakpoint
ALTER TABLE "seo_flow_runs"
  DROP COLUMN IF EXISTS "events_pending",
  DROP COLUMN IF EXISTS "trigger_run_id",
  DROP COLUMN IF EXISTS "calendar_ids",
  DROP COLUMN IF EXISTS "topic_ids",
  DROP COLUMN IF EXISTS "article_ids",
  DROP COLUMN IF EXISTS "attempts",
  DROP COLUMN IF EXISTS "error_type",
  DROP COLUMN IF EXISTS "claimed_at",
  DROP COLUMN IF EXISTS "running_at",
  DROP COLUMN IF EXISTS "next_attempt_at",
  DROP COLUMN IF EXISTS "max_attempts",
  DROP COLUMN IF EXISTS "attempt",
  DROP COLUMN IF EXISTS "workflow_version";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0074_workflow_engine.sql';
