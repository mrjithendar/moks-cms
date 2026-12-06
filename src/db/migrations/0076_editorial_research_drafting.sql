-- D-179 (docs/seo/DECISIONS.md): research briefs, drafts written from them, and the images of those drafts.
-- seo_editorial_research: one research brief per content_research_agent_flow run (unique run_id, so a retried run
-- writes the same row again). status complete (enough verified sources to write from), insufficient (the owner's
-- source minimum was not met; nothing is written) or failed (the researcher did not finish; `error` says why). The
-- latest brief of a calendar item is the one draft_topic_flow writes from; every earlier one is kept.
-- seo_drafts.research_id: the brief a draft was written from (null for drafts written by new_article_flow).
-- seo_draft_images: every image of a draft written by draft_topic_flow, one row per planned image or per image already
-- in the body, with its media library row, its place in the article and the metadata it was stored with. asset_type
-- featured_image | technical_diagram (drawn by the site from `diagram_source`, which stays editable) |
-- supporting_illustration (an image model's picture for one section) | inline_image (an image already in the body).
-- status requested → generated → inserted, or failed with `note`.
-- Rollback: src/db/rollback/0076_editorial_research_drafting.down.sql (manual).
CREATE TABLE IF NOT EXISTS "seo_editorial_research" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"calendar_id" uuid NOT NULL REFERENCES "seo_editorial_calendar"("id") ON DELETE CASCADE,
	"topic_id" uuid,
	"run_id" text NOT NULL,
	"status" text NOT NULL CHECK ("status" IN ('complete', 'insufficient', 'failed')),
	"topic" text DEFAULT '' NOT NULL,
	"scope" text DEFAULT '' NOT NULL,
	"search_intent" text DEFAULT '' NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"claims" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"conflicts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"gaps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"outline" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"internal_links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"search_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"model" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"researched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_editorial_research_run_idx" ON "seo_editorial_research" ("run_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_editorial_research_calendar_idx" ON "seo_editorial_research" ("calendar_id", "researched_at" DESC);--> statement-breakpoint
ALTER TABLE "seo_drafts" ADD COLUMN IF NOT EXISTS "research_id" uuid REFERENCES "seo_editorial_research"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_draft_images" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"calendar_id" uuid NOT NULL REFERENCES "seo_editorial_calendar"("id") ON DELETE CASCADE,
	"post_id" uuid NOT NULL REFERENCES "post"("id") ON DELETE CASCADE,
	"draft_id" uuid NOT NULL REFERENCES "seo_drafts"("id") ON DELETE CASCADE,
	"run_id" text,
	"asset_type" text NOT NULL CHECK ("asset_type" IN ('featured_image', 'technical_diagram', 'supporting_illustration', 'inline_image')),
	"placement" text NOT NULL CHECK ("placement" IN ('featured', 'inline')),
	"position" integer NOT NULL,
	"section" jsonb,
	"status" text DEFAULT 'requested' NOT NULL CHECK ("status" IN ('requested', 'generated', 'inserted', 'failed')),
	"job_id" uuid REFERENCES "media_generation_job"("id") ON DELETE SET NULL,
	"media_id" uuid REFERENCES "media"("id") ON DELETE SET NULL,
	"src" text,
	"filename" text,
	"alt" text,
	"title" text,
	"caption" text,
	"description" text,
	"credit" text,
	"mime" text,
	"width" integer,
	"height" integer,
	"bytes" integer,
	"diagram_source" jsonb,
	"generation" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"alt_issues" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_draft_images_place_idx" ON "seo_draft_images" ("draft_id", "position");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_draft_images_calendar_idx" ON "seo_draft_images" ("calendar_id", "position");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_draft_images_job_idx" ON "seo_draft_images" ("job_id") WHERE "job_id" IS NOT NULL;
