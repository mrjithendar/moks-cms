-- Rollback of 0095_unpublished_back_to_validated.sql (manual). Calendar item 3985513c shows as published again (as it
-- did before, while its post stays unpublished), its attempts lose the 'unpublished' mark, and the check takes its old
-- values.
UPDATE "seo_editorial_calendar" c SET "status" = 'published', "pipeline_state" = 'published', "pipeline_note" = NULL, "pipeline_at" = now(),
  "published_at" = (SELECT max(sp."published_at") FROM "seo_publications" sp WHERE sp."calendar_id" = c."id" AND sp."status" = 'published'),
  "publication_cancelled_by" = NULL, "publication_cancelled_at" = NULL, "publication_cancelled_reason" = NULL,
  "topic_state" = 'completed', "publication_state" = 'published', "lifecycle_at" = now(), "updated_at" = now()
WHERE c."id" = '3985513c-4fcb-4db5-8a53-aa929408f5a6' AND c."pipeline_state" = 'content_validated';--> statement-breakpoint
-- Fails while a post has a second published attempt (republished after an unpublish): mark the older one cancelled first.
DROP INDEX IF EXISTS "seo_publications_one_published";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_publications_one_published" ON "seo_publications" ("post_id") WHERE "status" = 'published';--> statement-breakpoint
UPDATE "seo_publications" SET "error_type" = NULL, "error" = NULL, "updated_at" = now() WHERE "error_type" = 'unpublished';--> statement-breakpoint
ALTER TABLE "seo_publications" DROP CONSTRAINT IF EXISTS "seo_publications_error_type_check";--> statement-breakpoint
ALTER TABLE "seo_publications" ADD CONSTRAINT "seo_publications_error_type_check"
  CHECK ("error_type" IS NULL OR "error_type" IN ('ineligible', 'duplicate', 'publish', 'lost', 'cancelled'));--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0095_unpublished_back_to_validated.sql';
