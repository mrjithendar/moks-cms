-- Manual rollback of 0068_editorial_automation.sql (never applied automatically). Roll the app back first: it reads
-- and writes these columns. Losing them loses the pipeline history only; posts, drafts and dates are untouched.
-- Before rolling back, pause automatic publishing (Settings → Editorial calendar): the old code schedules every
-- dated item by itself (handoff.ts autoScheduleReadyItem, #273).
DROP TABLE IF EXISTS "seo_calendar_events";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_editorial_calendar_pipeline_idx";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "last_publish_error";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "next_publish_at";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "publish_attempts";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "schedule_origin";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "pipeline_at";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "pipeline_note";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "pipeline_state";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0068_editorial_automation.sql';
