-- D-143 (docs/seo/DECISIONS.md): image plans, drawn architecture diagrams and labels for AI-generated images.
-- media.ai_generated: true for an image or video an image or video model made (a kept generation, a news desk AI
-- cover). The site labels such images "AI-generated" unless an admin switches the label off (MEDIA_AI_LABEL_OFF).
-- Existing rows are filled from image_generation (every kept result) and from the line both writers put in the
-- description ("AI-generated image (…)"; the news desk's template covers say "not AI" and stay false).
-- media_generation_job.page_slug: a job for a static page, whose text is then the brief's article, like a post's.
-- Rollback: src/db/rollback/0067_media_ai_generated.down.sql (manual).
ALTER TABLE "media" ADD COLUMN IF NOT EXISTS "ai_generated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "media" SET "ai_generated" = true
WHERE "id" IN (SELECT "media_id" FROM "image_generation" WHERE "media_id" IS NOT NULL)
   OR "description" ~ '(^|\n)AI-generated (image|video) \(';--> statement-breakpoint
ALTER TABLE "media_generation_job" ADD COLUMN IF NOT EXISTS "page_slug" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_generation_job_page_idx" ON "media_generation_job" ("page_slug", "created_at");
