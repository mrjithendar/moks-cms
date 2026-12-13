-- Rollback of 0091_git_items_auto_schedule.sql (manual). Git items that no one scheduled go back to a person's control.
UPDATE "seo_editorial_calendar" SET "schedule_origin" = 'person', "updated_at" = now()
WHERE "brief" ->> 'source' = 'git' AND "schedule_origin" IS NULL AND "scheduled_by" IS NULL
  AND "status" NOT IN ('published', 'dropped');--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0091_git_items_auto_schedule.sql';
