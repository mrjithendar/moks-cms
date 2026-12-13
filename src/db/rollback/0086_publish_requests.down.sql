-- Rollback of 0086_publish_requests.sql (manual). Pending publish requests are dropped with their columns (the posts
-- stay as they are: nothing was published by a request that had not been carried out). The one-off re-checks are not
-- undone: the moved items were re-checked or re-queued, and their history says so.
DROP INDEX IF EXISTS "seo_editorial_calendar_publish_request_idx";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "publish_request_note";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "publish_request_source";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "publish_request_publish_at";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "publish_request_mode";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "publish_request_at";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "publish_request_by_label";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "publish_request_by";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0086_publish_requests.sql';
