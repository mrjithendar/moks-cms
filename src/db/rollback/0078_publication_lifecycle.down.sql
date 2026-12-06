-- Rollback of 0078_publication_lifecycle.sql (manual). Run only with the SEO agent stopped or on a release before D-181.
-- Runs started by the publication tick are first given a trigger the old CHECK allows; the lifecycle history, the
-- publication attempts and the approvals are dropped (the pipeline_state history in seo_calendar_events stays).
UPDATE "seo_flow_runs" SET "triggered_by" = 'approval' WHERE "triggered_by" = 'publication';--> statement-breakpoint
ALTER TABLE "seo_flow_runs" DROP CONSTRAINT IF EXISTS "seo_flow_runs_triggered_by_check";--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD CONSTRAINT "seo_flow_runs_triggered_by_check" CHECK ("triggered_by" IN ('cron', 'manual', 'approval', 'flow', 'mcp', 'event'));--> statement-breakpoint
DROP TABLE IF EXISTS "seo_publications";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_lifecycle_events";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_editorial_calendar_publication_idx";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "publication_url";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "publication_cancelled_reason";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "publication_cancelled_at";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "publication_cancelled_by";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "validation_override_reason";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "validation_override_at";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "validation_override_by";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "rejected_reason";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "rejected_at";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "rejected_by";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "approved_content_hash";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "approval_note";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "approval_source";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "approved_at";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "approved_by_label";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "approved_by";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "lifecycle_at";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "publication_state";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "asset_state";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "draft_state";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "validation_state";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "topic_state";--> statement-breakpoint
DROP FUNCTION IF EXISTS "editorial_content_hash"(uuid);--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0078_publication_lifecycle.sql';
