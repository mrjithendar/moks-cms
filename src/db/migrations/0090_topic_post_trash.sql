-- D-220 (docs/seo/decisions/D-220-topics-and-articles-share-the-trash.md, KAN-106): a topic, its calendar item and its
-- article go to the trash, come back and are deleted for good together.
--   seo_topic_candidates.status 'trashed': in the trash (Topics → More → Trash); `trashed_status` is the status it
--     goes back to on restore.
--   seo_editorial_calendar.trashed_at / trashed_state: an item in the trash is dropped (hidden everywhere, as a deleted
--     item) and remembers what it was (status, pipeline state, date and time) to come back to.
-- Rollback: src/db/rollback/0090_topic_post_trash.down.sql (manual).
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "trashed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "trashed_status" text;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP CONSTRAINT IF EXISTS "seo_topic_candidates_status_check";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD CONSTRAINT "seo_topic_candidates_status_check" CHECK ("status" IN ('new', 'scheduled', 'rejected', 'routed', 'expired', 'deleted', 'archived', 'trashed'));--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "trashed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "trashed_state" jsonb;
