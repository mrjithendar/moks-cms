-- Rollback of 0090_topic_post_trash.sql (manual). Topics in the trash go back to the status they had; calendar items in
-- the trash stay dropped (deleted). Then the old status rule and the columns go.
UPDATE "seo_topic_candidates" SET "status" = coalesce("trashed_status", 'deleted'), "updated_at" = now() WHERE "status" = 'trashed';--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP CONSTRAINT IF EXISTS "seo_topic_candidates_status_check";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD CONSTRAINT "seo_topic_candidates_status_check" CHECK ("status" IN ('new', 'scheduled', 'rejected', 'routed', 'expired', 'deleted', 'archived'));--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "trashed_status";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "trashed_at";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "trashed_state";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "trashed_at";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0090_topic_post_trash.sql';
