-- Manual rollback of 0077_article_quality.sql (never applied automatically). Roll the app back first. Items waiting
-- for a person's approval go back to images_generated, where the old code validates them again.
UPDATE "seo_editorial_calendar" SET "pipeline_state" = 'images_generated' WHERE "pipeline_state" = 'ready_for_review';--> statement-breakpoint
DROP TABLE IF EXISTS "seo_visual_audits";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_quality_checks";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_quality_runs";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0077_article_quality.sql';
