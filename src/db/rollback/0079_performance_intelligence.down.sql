-- Rollback of 0079_performance_intelligence.sql (manual). Run only on a release before D-182. Crew recommendations
-- stay (as ordinary recommendations, which automatic drafting may then use); their reports and per-article audits go.
ALTER TABLE "seo_recommendation_evidence" DROP CONSTRAINT IF EXISTS "seo_recommendation_evidence_basis_check";--> statement-breakpoint
ALTER TABLE "seo_recommendation_evidence" DROP COLUMN IF EXISTS "basis";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_recommendations_report_idx";--> statement-breakpoint
ALTER TABLE "seo_recommendations" DROP COLUMN IF EXISTS "report_id";--> statement-breakpoint
ALTER TABLE "seo_recommendations" DROP CONSTRAINT IF EXISTS "seo_recommendations_origin_check";--> statement-breakpoint
ALTER TABLE "seo_recommendations" DROP COLUMN IF EXISTS "origin";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_performance_articles";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_performance_reports";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0079_performance_intelligence.sql';
