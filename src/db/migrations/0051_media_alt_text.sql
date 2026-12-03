-- AI alt text for the media library (D-132, lib/media-gen/alt-text.ts). Additive only: two new tables, nothing else
-- is touched.
-- 1. media_alt_suggestion: the review queue. One row per suggestion a vision model wrote for an image; nothing is
--    written to the image until a person accepts it (status pending → accepted | rejected). At most one pending
--    suggestion per image. final_alt is what was saved when it was accepted (the reviewer may edit the suggestion).
-- 2. media_alt_run: one "Suggest alt text for all images missing it" run, worked through in batches by the job queue
--    (kind media_alt_text). It holds the progress the library shows and where the run has got to (cursor_id: images
--    are taken in id order). At most one run is queued or running at a time.
-- Costs are what LiteLLM charged (x-litellm-response-cost), in millionths of a US dollar, as in practice_ai_usage.
-- Rollback: src/db/rollback/0051_media_alt_text.down.sql.
CREATE TABLE IF NOT EXISTS "media_alt_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"processed" integer DEFAULT 0 NOT NULL,
	"suggested" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"cost_micro_usd" bigint DEFAULT 0 NOT NULL,
	"model" text,
	"error" text,
	"cursor_id" uuid,
	"started_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_alt_run_status_check" CHECK ("status" IN ('queued', 'running', 'done', 'failed', 'cancelled'))
);--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "media_alt_run" ADD CONSTRAINT "media_alt_run_started_by_user_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
-- The indexed expression is true for every row the index holds, so a second queued or running run is a unique violation.
CREATE UNIQUE INDEX IF NOT EXISTS "media_alt_run_one_active" ON "media_alt_run" (("status" IN ('queued', 'running'))) WHERE "status" IN ('queued', 'running');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_alt_run_created_idx" ON "media_alt_run" ("created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "media_alt_suggestion" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"media_id" uuid NOT NULL,
	"suggestion" text NOT NULL,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"source" text DEFAULT 'single' NOT NULL,
	"run_id" uuid,
	"model" text NOT NULL,
	"cost_micro_usd" bigint,
	"final_alt" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	CONSTRAINT "media_alt_suggestion_status_check" CHECK ("status" IN ('pending', 'accepted', 'rejected')),
	CONSTRAINT "media_alt_suggestion_source_check" CHECK ("source" IN ('single', 'bulk'))
);--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "media_alt_suggestion" ADD CONSTRAINT "media_alt_suggestion_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "media_alt_suggestion" ADD CONSTRAINT "media_alt_suggestion_run_id_media_alt_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."media_alt_run"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "media_alt_suggestion" ADD CONSTRAINT "media_alt_suggestion_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "media_alt_suggestion" ADD CONSTRAINT "media_alt_suggestion_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "media_alt_suggestion_one_pending" ON "media_alt_suggestion" ("media_id") WHERE "status" = 'pending';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_alt_suggestion_status_idx" ON "media_alt_suggestion" ("status", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_alt_suggestion_media_idx" ON "media_alt_suggestion" ("media_id", "created_at");
