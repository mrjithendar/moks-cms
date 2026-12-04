-- Manual rollback of 0067_media_ai_generated.sql (never applied automatically). Roll the app back first: it writes
-- both columns. Dropping media.ai_generated loses only the flag (the description still says "AI-generated"); a page
-- job's page link is lost, its results stay in the media library.
DROP INDEX IF EXISTS "media_generation_job_page_idx";--> statement-breakpoint
ALTER TABLE "media_generation_job" DROP COLUMN IF EXISTS "page_slug";--> statement-breakpoint
ALTER TABLE "media" DROP COLUMN IF EXISTS "ai_generated";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0067_media_ai_generated.sql';
