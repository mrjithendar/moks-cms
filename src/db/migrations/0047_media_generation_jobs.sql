-- Image and video generation as background jobs run by the SEO agent's Visual crew, through LiteLLM (D-112).
-- 1. media_generation_job: one row per request (who, what, which flow run, progress, attempts, usage, the outcome).
--    One active job per identical request (dedupe_key among pending/queued/running/reviewing): a double click or an
--    impatient retry gets the job that is already running.
-- 2. image_generation (each generated image or video, since 0027) gets its job, attempt and variant, the prompt that
--    made it, the reviewer's verdict and the metadata written for it. Rows from before keep working as they were.
-- 3. media gets tags (the metadata agent's, editable in the library).
-- 4. The direct Gemini integration is gone (images and video are LiteLLM models now): its saved settings are moved
--    out of the `integrations` setting into llm_config_archive (the model names and options; the sealed key is never
--    copied, so no copy of the secret survives), and the runtime settings saved under the GEMINI_* names move to the
--    MEDIA_* names. llm_config_archive is the same table D-110 (0045) creates, so both migrations can run in either order.
-- Rollback: src/db/rollback/0047_media_generation_jobs.down.sql.
CREATE TABLE IF NOT EXISTS "media_generation_job" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"user_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"purpose" text DEFAULT 'custom' NOT NULL,
	"preset" text,
	"title" text DEFAULT '' NOT NULL,
	"prompt" text NOT NULL,
	"final_prompt" text,
	"brief" jsonb,
	"request" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"post_id" uuid,
	"source" text DEFAULT 'prompt' NOT NULL,
	"mode" text DEFAULT 'crew' NOT NULL,
	"flow" text,
	"run_id" text,
	"triggered_by" text DEFAULT 'manual' NOT NULL,
	"step" text,
	"progress" integer DEFAULT 0 NOT NULL,
	"message" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 1 NOT NULL,
	"dispatches" integer DEFAULT 0 NOT NULL,
	"requested_count" integer DEFAULT 1 NOT NULL,
	"output_count" integer DEFAULT 0 NOT NULL,
	"backend" jsonb,
	"usage" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error_code" text,
	"error_message" text,
	"dedupe_key" text,
	"retry_of" uuid,
	"heartbeat_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_generation_job_kind_check" CHECK ("kind" IN ('image', 'video')),
	CONSTRAINT "media_generation_job_status_check" CHECK ("status" IN ('pending', 'queued', 'running', 'reviewing', 'completed', 'failed', 'cancelled')),
	CONSTRAINT "media_generation_job_mode_check" CHECK ("mode" IN ('crew', 'direct'))
);--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "media_generation_job" ADD CONSTRAINT "media_generation_job_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "media_generation_job" ADD CONSTRAINT "media_generation_job_post_id_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."post"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "media_generation_job_active_dedupe" ON "media_generation_job" ("dedupe_key") WHERE "status" IN ('pending', 'queued', 'running', 'reviewing') AND "dedupe_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_generation_job_user_created_idx" ON "media_generation_job" ("user_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_generation_job_status_idx" ON "media_generation_job" ("status", "updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_generation_job_post_idx" ON "media_generation_job" ("post_id", "created_at");--> statement-breakpoint
ALTER TABLE "image_generation" ADD COLUMN IF NOT EXISTS "job_id" uuid;--> statement-breakpoint
ALTER TABLE "image_generation" ADD COLUMN IF NOT EXISTS "attempt" integer;--> statement-breakpoint
ALTER TABLE "image_generation" ADD COLUMN IF NOT EXISTS "variant" integer;--> statement-breakpoint
ALTER TABLE "image_generation" ADD COLUMN IF NOT EXISTS "prompt" text;--> statement-breakpoint
ALTER TABLE "image_generation" ADD COLUMN IF NOT EXISTS "review" jsonb;--> statement-breakpoint
ALTER TABLE "image_generation" ADD COLUMN IF NOT EXISTS "details" jsonb;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "image_generation" ADD CONSTRAINT "image_generation_job_id_media_generation_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."media_generation_job"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "image_generation_job_idx" ON "image_generation" ("job_id", "attempt", "variant");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "image_generation_media_idx" ON "image_generation" ("media_id");--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN IF NOT EXISTS "tags" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "llm_config_archive" (
	"id" bigserial PRIMARY KEY,
	"source" text NOT NULL,
	"item" jsonb NOT NULL,
	"archived_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
INSERT INTO "llm_config_archive" ("source", "item")
SELECT 'setting:integrations.gemini', ("value"->'gemini') - 'apiKey'
FROM "setting" WHERE "key" = 'integrations' AND jsonb_typeof("value"->'gemini') = 'object';--> statement-breakpoint
UPDATE "setting" SET "value" = "value" - 'gemini', "updated_at" = now() WHERE "key" = 'integrations' AND "value" ? 'gemini';--> statement-breakpoint
INSERT INTO "llm_config_archive" ("source", "item")
SELECT 'setting:runtime.values', jsonb_object_agg(k, v)
FROM "setting", jsonb_each("value"->'values') AS e(k, v)
WHERE "key" = 'runtime' AND k IN ('GEMINI_VIDEO_MODEL', 'GEMINI_VIDEO_RESOLUTION', 'GEMINI_VIDEO_SECONDS')
HAVING count(*) > 0;--> statement-breakpoint
-- GEMINI_* runtime values → MEDIA_* (a value already saved under the new name wins); the video model, resolution and
-- length are LiteLLM's and the request's now.
UPDATE "setting" SET "value" = jsonb_set("value", '{values}', (
	SELECT COALESCE(jsonb_object_agg(CASE k
		WHEN 'GEMINI_IMAGE_USER_HOURLY_LIMIT' THEN 'MEDIA_IMAGE_USER_HOURLY_LIMIT'
		WHEN 'GEMINI_IMAGE_DAILY_LIMIT' THEN 'MEDIA_IMAGE_DAILY_LIMIT'
		WHEN 'GEMINI_IMAGE_USER_CONCURRENCY' THEN 'MEDIA_JOB_USER_CONCURRENCY'
		WHEN 'GEMINI_IMAGE_TIMEOUT_MS' THEN 'MEDIA_IMAGE_TIMEOUT_MS'
		WHEN 'GEMINI_VIDEO_USER_HOURLY_LIMIT' THEN 'MEDIA_VIDEO_USER_HOURLY_LIMIT'
		WHEN 'GEMINI_VIDEO_DAILY_LIMIT' THEN 'MEDIA_VIDEO_DAILY_LIMIT'
		WHEN 'GEMINI_VIDEO_TIMEOUT_MS' THEN 'MEDIA_VIDEO_TIMEOUT_MS'
		ELSE k END, v), '{}'::jsonb)
	FROM jsonb_each("value"->'values') AS e(k, v)
	WHERE k NOT IN ('GEMINI_VIDEO_MODEL', 'GEMINI_VIDEO_RESOLUTION', 'GEMINI_VIDEO_SECONDS')
		AND NOT (k LIKE 'GEMINI\_%' AND ("value"->'values') ? replace(replace(replace(k, 'GEMINI_IMAGE_USER_CONCURRENCY', 'MEDIA_JOB_USER_CONCURRENCY'), 'GEMINI_IMAGE_', 'MEDIA_IMAGE_'), 'GEMINI_VIDEO_', 'MEDIA_VIDEO_'))
)), "updated_at" = now()
WHERE "key" = 'runtime' AND jsonb_typeof("value"->'values') = 'object' AND EXISTS (SELECT 1 FROM jsonb_object_keys("value"->'values') AS k WHERE k LIKE 'GEMINI\_%');
