-- Rollback of 0099_workflow_reliability.sql (manual). Run only after deploying code from before it: that code never
-- reads these columns or the table. Dropping them loses only bookkeeping (after-publish reconciliation, schedule
-- back-off, in-flight DataForSEO holds); no post, topic or spend record is touched.
DROP TABLE IF EXISTS "dataforseo_budget_holds";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "schedule_error";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "schedule_retry_at";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "schedule_failures";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_publications_after_publish_due";--> statement-breakpoint
ALTER TABLE "seo_publications" DROP COLUMN IF EXISTS "after_publish_attempts";--> statement-breakpoint
ALTER TABLE "seo_publications" DROP COLUMN IF EXISTS "after_publish_error";--> statement-breakpoint
ALTER TABLE "seo_publications" DROP COLUMN IF EXISTS "after_publish_at";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0099_workflow_reliability.sql';
