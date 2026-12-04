-- Manual rollback of 0070_editorial_ranking.sql (never applied automatically). Roll the app back first. Loses trained
-- topic models and who selected each topic; scores and calendar entries stay.
DROP INDEX IF EXISTS "seo_topic_candidates_score_idx";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "planned_at";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "selected_by";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_topic_models";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0070_editorial_ranking.sql';
