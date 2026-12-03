-- D-142 (docs/seo/DECISIONS.md): the editor's "Draft from the text" runs on the Visual crew. A draft is a
-- media_generation_job of kind 'infographic', run by image_generation_flow; the crew's checked draft is kept in `brief`
-- for the dialog. Nothing else changes: only the kind check allows the new value.
-- Rollback: src/db/rollback/0066_media_job_infographic.down.sql (manual).
ALTER TABLE "media_generation_job" DROP CONSTRAINT IF EXISTS "media_generation_job_kind_check";--> statement-breakpoint
ALTER TABLE "media_generation_job" ADD CONSTRAINT "media_generation_job_kind_check" CHECK ("kind" IN ('image', 'video', 'infographic'));
