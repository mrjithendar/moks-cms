-- Manual rollback of 0066_media_job_infographic.sql (never applied automatically). Roll the app back first: it records
-- infographic drafts as jobs. Infographic draft jobs are deleted (they hold only a draft the author already saw or
-- dropped; nothing in the media library refers to them), then the kind check goes back to images and videos.
DELETE FROM "media_generation_job" WHERE "kind" = 'infographic';--> statement-breakpoint
ALTER TABLE "media_generation_job" DROP CONSTRAINT IF EXISTS "media_generation_job_kind_check";--> statement-breakpoint
ALTER TABLE "media_generation_job" ADD CONSTRAINT "media_generation_job_kind_check" CHECK ("kind" IN ('image', 'video'));--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0066_media_job_infographic.sql';
