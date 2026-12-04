-- Manual rollback of 0072_topic_validation.sql (never applied automatically). Roll the app back first. Routed topics go
-- back to rejected (the status the old code knows); their recommendations stay in Recommendations / Content audit.
UPDATE "seo_topic_candidates" SET "status" = 'rejected' WHERE "status" = 'routed';--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP CONSTRAINT IF EXISTS "seo_topic_candidates_status_check";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD CONSTRAINT "seo_topic_candidates_status_check" CHECK ("status" IN ('discovered', 'selected', 'rejected', 'scheduled', 'expired'));--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "recommendation_id";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "validated_at";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "validation";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0072_topic_validation.sql';
