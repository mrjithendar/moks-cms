-- Manual rollback of 0047_media_generation_jobs.sql (never applied automatically). Run it only together with a
-- rollback of the code (the earlier release still calls Gemini directly and reads its settings from `integrations`).
-- - The jobs are dropped; the generated images and videos stay in the media library (media rows and their objects).
-- - The Gemini integration's archived options come back into `integrations` WITHOUT the key (it was never archived):
--   paste the key again in Settings → Editorial calendar → Image generation, or set GEMINI_API_KEY.
-- - The MEDIA_* runtime values are not renamed back: the earlier release reads GEMINI_*; set them again there.
-- - llm_config_archive is kept (0045, D-110, uses it too).
ALTER TABLE "image_generation" DROP CONSTRAINT IF EXISTS "image_generation_job_id_media_generation_job_id_fk";--> statement-breakpoint
DROP INDEX IF EXISTS "image_generation_job_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "image_generation_media_idx";--> statement-breakpoint
ALTER TABLE "image_generation" DROP COLUMN IF EXISTS "job_id", DROP COLUMN IF EXISTS "attempt", DROP COLUMN IF EXISTS "variant", DROP COLUMN IF EXISTS "prompt", DROP COLUMN IF EXISTS "review", DROP COLUMN IF EXISTS "details";--> statement-breakpoint
DROP TABLE IF EXISTS "media_generation_job";--> statement-breakpoint
ALTER TABLE "media" DROP COLUMN IF EXISTS "tags";--> statement-breakpoint
UPDATE "setting" SET "value" = jsonb_set("value", '{gemini}', a."item" || '{"apiKey": null, "enabled": false}'::jsonb, true), "updated_at" = now()
FROM (SELECT "item" FROM "llm_config_archive" WHERE "source" = 'setting:integrations.gemini' ORDER BY "id" DESC LIMIT 1) AS a
WHERE "key" = 'integrations' AND NOT ("value" ? 'gemini');--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0047_media_generation_jobs.sql';
