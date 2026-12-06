-- D-178 (docs/seo/DECISIONS.md): three editorial flows replace topic discovery, selection and validation.
--   find_content_topics_flow      every minute; each source is asked only when its own interval has passed
--   validate_calendar_topic_flow  the Editorial Strategist validates new topics (valid, invalid, held, failed)
--   schedule_topic_flow           deterministic ranking; at most five valid topics per run get calendar dates
-- seo_topic_candidates.status: new (was discovered) → scheduled, or rejected / routed / expired. 'selected' goes: there
-- is no separate selection step. validation_status: the validator's verdict (new until it has looked). title and summary
-- stay the topic's original words; the validator's improved_* columns sit beside them. validation_claimed_by/_at and
-- schedule_claimed_by/_at: which run holds the topic (atomic claims, so two runs never take the same topic; a claim
-- older than the flow's lease is taken over).
-- seo_topic_source_items: one row per source item (an article URL, an X search, a Search Console gap, a content idea, a
-- DataForSEO keyword) ever ingested, with the topic it became: the same item seen again updates that topic once per
-- run, never makes a second one.
-- seo_discovery_sources: per source, when it was last asked, its outcome and when it is next due (the owner's interval,
-- and a back-off after failures), so one failing source never stops the others and a source is not asked too often.
-- The old flows' schedules and catalogue rows go; the Editorial planning and Topic validation crews go with them, and
-- their two built-in skills.
-- Rollback: src/db/rollback/0075_editorial_topic_flows.down.sql (manual).
ALTER TABLE "seo_topic_candidates" DROP CONSTRAINT IF EXISTS "seo_topic_candidates_status_check";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "validation_status" text DEFAULT 'new' NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "improved_title" text;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "improved_description" text;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "angle" text;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "audience" text;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "improved_keywords" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "validation_score" double precision;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "validation_explanation" text;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "validation_evidence" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "validation_model" jsonb;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "validation_error" text;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "validation_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "validation_claimed_by" text;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "validation_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "schedule_claimed_by" text;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "schedule_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "scheduled_for" timestamp with time zone;--> statement-breakpoint
-- Existing topics: only one the Topic validation crew found valid (D-162) counts as validated; scheduled ones were
-- planned, so valid; rejected and routed ones are invalid. Everything else is validated again by the new flow.
UPDATE "seo_topic_candidates" SET "validation_status" = CASE
    WHEN "status" = 'scheduled' THEN 'valid'
    WHEN "status" IN ('rejected', 'routed') THEN 'invalid'
    WHEN "validation"->'research'->>'outcome' = 'valid' THEN 'valid'
    ELSE 'new' END;--> statement-breakpoint
UPDATE "seo_topic_candidates" SET "status" = 'new' WHERE "status" IN ('discovered', 'selected');--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ALTER COLUMN "status" SET DEFAULT 'new';--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD CONSTRAINT "seo_topic_candidates_status_check" CHECK ("status" IN ('new', 'scheduled', 'rejected', 'routed', 'expired'));--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP CONSTRAINT IF EXISTS "seo_topic_candidates_validation_status_check";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD CONSTRAINT "seo_topic_candidates_validation_status_check" CHECK ("validation_status" IN ('new', 'valid', 'invalid', 'held', 'failed'));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_topic_candidates_validation_idx" ON "seo_topic_candidates" ("validation_status", "last_seen_at" DESC) WHERE "status" = 'new';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_topic_source_items" (
	"source" text NOT NULL CHECK ("source" IN ('x_trend', 'x_search', 'news', 'gsc_gap', 'content_idea', 'dataforseo')),
	"item_key" text NOT NULL CHECK (char_length("item_key") BETWEEN 1 AND 600),
	"candidate_id" uuid REFERENCES "seo_topic_candidates"("id") ON DELETE CASCADE,
	"url" text,
	"title" text,
	"published_at" timestamp with time zone,
	"first_run_id" text,
	"last_run_id" text,
	"seen_count" integer DEFAULT 1 NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	PRIMARY KEY ("source", "item_key")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_topic_source_items_candidate_idx" ON "seo_topic_source_items" ("candidate_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_discovery_sources" (
	"source" text PRIMARY KEY NOT NULL CHECK ("source" IN ('x', 'dataforseo', 'news', 'gsc', 'ideas')),
	"last_attempt_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_status" text CHECK ("last_status" IN ('succeeded', 'empty', 'failed', 'skipped')),
	"last_error" text,
	"last_note" text,
	"last_found" integer,
	"last_run_id" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"next_due_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DELETE FROM "seo_flow_schedules" WHERE "flow_name" IN ('editorial_discovery_flow', 'topic_validation_flow');--> statement-breakpoint
UPDATE "seo_flow_schedules" SET "flow_name" = 'schedule_topic_flow', "inputs" = '{}'::jsonb,
  "default_inputs" = CASE WHEN "default_inputs" IS NULL THEN NULL ELSE '{}'::jsonb END,
  "description" = 'Schedules the best valid topics (at most five a run) on the editorial calendar.', "armed_at" = now(), "updated_at" = now(), "updated_by" = 'migration 0075'
  WHERE "flow_name" = 'editorial_selection_flow';--> statement-breakpoint
INSERT INTO "seo_flow_schedules" ("name", "flow_name", "description", "cron", "timezone", "inputs", "builtin", "default_cron", "default_timezone", "default_inputs", "updated_by")
VALUES ('find-content-topics', 'find_content_topics_flow', 'Topic discovery every minute: each source is asked only when its own interval has passed (Topic discovery settings).', '* * * * *', 'Etc/UTC', '{}'::jsonb, true, '* * * * *', 'Etc/UTC', '{}'::jsonb, 'migration 0075')
ON CONFLICT ("name") DO NOTHING;--> statement-breakpoint
DELETE FROM "crewai_flows" WHERE "key" IN ('editorial_discovery_flow', 'editorial_selection_flow', 'topic_validation_flow');--> statement-breakpoint
DELETE FROM "crewai_crews" WHERE "key" IN ('planning', 'topic_validation');--> statement-breakpoint
-- Their two built-in skills targeted only those crews' agents (planning.planner, topic_validation.reviewer).
DELETE FROM "seo_agent_skills" WHERE "builtin" AND "name" IN ('editorial-planning', 'topic-validation');
