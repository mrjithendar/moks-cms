-- Manual rollback of 0075_editorial_topic_flows.sql (never applied automatically). Roll the app back first. New topics
-- go back to discovered; the validator's columns, the source items and source state are dropped (the topics' original
-- title and summary were never changed). The every-minute schedule is removed; schedules moved to schedule_topic_flow
-- go back to editorial_selection_flow. The old flows' catalogue rows come back when the old agent reports them.
ALTER TABLE "seo_topic_candidates" DROP CONSTRAINT IF EXISTS "seo_topic_candidates_status_check";--> statement-breakpoint
UPDATE "seo_topic_candidates" SET "status" = 'discovered' WHERE "status" = 'new';--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD CONSTRAINT "seo_topic_candidates_status_check" CHECK ("status" IN ('discovered', 'selected', 'rejected', 'scheduled', 'expired', 'routed'));--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ALTER COLUMN "status" SET DEFAULT 'discovered';--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP CONSTRAINT IF EXISTS "seo_topic_candidates_validation_status_check";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_topic_candidates_validation_idx";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "validation_status";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "improved_title";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "improved_description";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "angle";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "audience";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "improved_keywords";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "validation_score";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "validation_explanation";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "validation_evidence";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "validation_model";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "validation_error";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "validation_attempts";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "validation_claimed_by";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "validation_claimed_at";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "schedule_claimed_by";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "schedule_claimed_at";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "scheduled_for";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_topic_source_items";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_discovery_sources";--> statement-breakpoint
DELETE FROM "seo_flow_schedules" WHERE "name" = 'find-content-topics';--> statement-breakpoint
UPDATE "seo_flow_schedules" SET "flow_name" = 'editorial_selection_flow', "armed_at" = now(), "updated_at" = now(), "updated_by" = 'rollback 0075' WHERE "flow_name" = 'schedule_topic_flow';--> statement-breakpoint
DELETE FROM "seo_flow_schedules" WHERE "flow_name" IN ('find_content_topics_flow', 'validate_calendar_topic_flow');--> statement-breakpoint
DELETE FROM "crewai_flows" WHERE "key" IN ('find_content_topics_flow', 'validate_calendar_topic_flow', 'schedule_topic_flow');--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0075_editorial_topic_flows.sql';
