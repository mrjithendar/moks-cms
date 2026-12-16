-- Rollback of 0103_schedule_skipped.sql (manual). Run only after deploying code from before it (an older seo-agent never
-- writes `skipped`). Slots recorded `skipped` lose that status (they read as not yet recorded); their reason stays in
-- last_error.
UPDATE "seo_flow_schedules" SET "last_status" = NULL WHERE "last_status" = 'skipped';--> statement-breakpoint
ALTER TABLE "seo_flow_schedules" DROP CONSTRAINT IF EXISTS "seo_flow_schedules_last_status_check";--> statement-breakpoint
ALTER TABLE "seo_flow_schedules" ADD CONSTRAINT "seo_flow_schedules_last_status_check"
  CHECK ("last_status" IN ('starting', 'started', 'already_running', 'failed'));--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" IN ('0103_schedule_skipped.sql', '0102_schedule_skipped.sql');
