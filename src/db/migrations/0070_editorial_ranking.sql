-- D-151 (docs/seo/DECISIONS.md): topic ranking and selection.
-- seo_topic_models: logistic models over the ranking factors, trained on what published topics achieved (the SEO
-- feedback loop trains them). Only an `active` model that passed its evaluation is used, and only when the owner
-- switches "use the topic model" on; otherwise the owner's weights score topics.
-- seo_topic_candidates.selected_by: who selected a topic (a person, or "editorial-automation" at the owner's minimum
-- score); planned_at: when the planning crew planned it.
-- Rollback: src/db/rollback/0070_editorial_ranking.down.sql (manual).
CREATE TABLE IF NOT EXISTS "seo_topic_models" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"version" integer NOT NULL UNIQUE,
	"coefficients" jsonb NOT NULL,
	"intercept" double precision DEFAULT 0 NOT NULL,
	"means" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"n_samples" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_topic_models_one_active" ON "seo_topic_models" ("active") WHERE "active";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "selected_by" text;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "planned_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_topic_candidates_score_idx" ON "seo_topic_candidates" ("status", "score" DESC NULLS LAST);
