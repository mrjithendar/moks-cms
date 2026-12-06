-- Manual rollback of 0076_editorial_research_drafting.sql (never applied automatically). Roll the app back first.
-- Research briefs and the image records of drafts are deleted; the drafts, posts and media library images stay.
DROP TABLE IF EXISTS "seo_draft_images";--> statement-breakpoint
ALTER TABLE "seo_drafts" DROP COLUMN IF EXISTS "research_id";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_editorial_research";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0076_editorial_research_drafting.sql';
