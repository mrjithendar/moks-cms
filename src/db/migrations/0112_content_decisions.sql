-- KAN-163 (docs/seo/decisions/D-386-content-decisions.md): one content decision per topic and per calendar item, from
-- one vocabulary: create | update | merge | expand | refresh | retire (src/lib/editorial/decision.ts, pure rules). The
-- decision, its one-sentence reason, the rule that made it and the inputs it read are stored so a person sees why.
-- content_decision_proposal (calendar items only): what a person proposed from that decision in the Calendar
-- ({decision, state: proposed | awaiting_confirmation | confirmed | dismissed, recommendationId, by, at, ...}). Merge and
-- retire only ever propose: an admin confirms, and nothing is unpublished, redirected or rewritten by any of this.
-- Additive only: nullable columns, no default rewrite of existing rows, no constraint on existing data beyond the new
-- columns' own values. Rollback: src/db/rollback/0112_content_decisions.down.sql (manual).
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "content_decision" text CHECK ("content_decision" IN ('create', 'update', 'merge', 'expand', 'refresh', 'retire'));--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "content_decision_reason" text;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "content_decision_inputs" jsonb;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "content_decision_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "content_decision_proposal" jsonb;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "content_decision" text CHECK ("content_decision" IN ('create', 'update', 'merge', 'expand', 'refresh', 'retire'));--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "content_decision_reason" text;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "content_decision_inputs" jsonb;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "content_decision_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_editorial_calendar_content_decision_idx" ON "seo_editorial_calendar" ("content_decision") WHERE "content_decision" IS NOT NULL;
