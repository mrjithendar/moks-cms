-- D-156 (docs/seo/DECISIONS.md): the SEO feedback loop.
-- seo_topic_outcomes: one row per published editorial calendar article: what was predicted when its topic was selected
-- (the factor values and score frozen in the calendar brief) and what it measured afterwards in Search Console and GA4
-- over three windows from the day after publication: days 1-7 (d7), days 1-28 (d28) and days 29-56 (d56). A window is
-- recorded only once the synced data covers it; nothing is estimated. The topic model (seo_topic_models, D-151) is
-- trained on these rows by editorial_feedback_flow.
-- Rollback: src/db/rollback/0071_editorial_feedback.down.sql (manual).
CREATE TABLE IF NOT EXISTS "seo_topic_outcomes" (
	"calendar_id" uuid PRIMARY KEY NOT NULL REFERENCES "seo_editorial_calendar"("id") ON DELETE CASCADE,
	"candidate_id" uuid,
	"post_id" uuid NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"category" text,
	"source" text,
	"source_kinds" text[] DEFAULT '{}'::text[] NOT NULL,
	"factors" jsonb,
	"predicted" double precision,
	"method" text,
	"d7" jsonb,
	"d28" jsonb,
	"d56" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_topic_outcomes_published_idx" ON "seo_topic_outcomes" ("published_at");
