-- Rollback of 0112_content_decisions.sql (manual): the stored content decisions, their reasons and inputs, and the
-- Calendar proposals go. Topics, calendar items, posts and the Content audit / Technical SEO recommendations a proposal
-- created are untouched (those recommendations stay in the review queue as ordinary pending suggestions).
DROP INDEX IF EXISTS "seo_editorial_calendar_content_decision_idx";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "content_decision_at";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "content_decision_inputs";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "content_decision_reason";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP COLUMN IF EXISTS "content_decision";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "content_decision_proposal";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "content_decision_at";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "content_decision_inputs";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "content_decision_reason";--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "content_decision";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0112_content_decisions.sql';
