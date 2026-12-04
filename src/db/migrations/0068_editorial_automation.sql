-- D-148 (docs/seo/DECISIONS.md): editorial automation, lifecycle states and safe automatic publishing.
-- seo_editorial_calendar.pipeline_state: where the item is in the editorial pipeline (lib/editorial/pipeline.ts
-- PIPELINE_STATES): topic_selected, calendar_created, article_research, article_drafted, images_generated,
-- content_validated, scheduled, published, or a failure: research_failed, generation_failed, image_generation_failed,
-- validation_failed, publish_failed, cancelled. pipeline_note says why, pipeline_at when it changed.
-- schedule_origin: who controls the item's schedule: NULL (nobody yet: the "Fully automated" policy may schedule it),
-- 'automation' (that policy scheduled it) or 'person' (a person scheduled, dated or unscheduled it: automation leaves it
-- alone). Only automation-scheduled posts are held by the emergency pause and re-checked before publishing.
-- publish_attempts / next_publish_at / last_publish_error: retries with backoff when publishing a post fails.
-- seo_calendar_events: every state change of an item, with who or what made it (history and audit of automation).
-- Existing rows get the state their draft and post are in now.
-- Rollback: src/db/rollback/0068_editorial_automation.down.sql (manual).
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "pipeline_state" text DEFAULT 'calendar_created' NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "pipeline_note" text;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "pipeline_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "schedule_origin" text;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "publish_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "next_publish_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "last_publish_error" text;--> statement-breakpoint
UPDATE "seo_editorial_calendar" c SET "pipeline_state" = CASE
    WHEN c."status" = 'dropped' THEN 'cancelled'
    WHEN c."status" = 'published' OR p."status" = 'published' THEN 'published'
    WHEN p."status" = 'scheduled' THEN 'scheduled'
    WHEN d."status" = 'generating' THEN 'article_research'
    WHEN d."status" = 'generation_failed' AND (p."body" IS NULL OR ltrim(p."body") LIKE '> Draft created from the SEO editorial calendar%') THEN 'generation_failed'
    WHEN p."id" IS NOT NULL AND ltrim(p."body") NOT LIKE '> Draft created from the SEO editorial calendar%' THEN 'article_drafted'
    ELSE 'calendar_created' END,
  "schedule_origin" = CASE WHEN p."status" = 'scheduled' THEN 'person' ELSE NULL END,
  "pipeline_at" = c."updated_at"
FROM "seo_editorial_calendar" c2
LEFT JOIN "post" p ON p."id" = c2."post_id" AND p."deleted_at" IS NULL
LEFT JOIN LATERAL (SELECT sd."status" FROM "seo_drafts" sd WHERE sd."calendar_id" = c2."id" AND sd."kind" = 'new_article' ORDER BY sd."created_at" DESC LIMIT 1) d ON true
WHERE c2."id" = c."id";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_editorial_calendar_pipeline_idx" ON "seo_editorial_calendar" ("pipeline_state", "pipeline_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_calendar_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"calendar_id" uuid NOT NULL REFERENCES "seo_editorial_calendar"("id") ON DELETE CASCADE,
	"state" text NOT NULL,
	"from_state" text,
	"note" text,
	"actor" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_calendar_events_item_idx" ON "seo_calendar_events" ("calendar_id", "at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_calendar_events_at_idx" ON "seo_calendar_events" ("at");
