-- Rollback of 0089_topic_delete_archive.sql (manual). A deleted topic becomes rejected (still never added again by
-- discovery, now listed under Rejected); an archived one goes back to scheduled. Then the old status rule.
UPDATE "seo_topic_candidates" SET "status" = 'rejected', "updated_at" = now() WHERE "status" = 'deleted';--> statement-breakpoint
UPDATE "seo_topic_candidates" SET "status" = 'scheduled', "updated_at" = now() WHERE "status" = 'archived';--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" DROP CONSTRAINT IF EXISTS "seo_topic_candidates_status_check";--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD CONSTRAINT "seo_topic_candidates_status_check" CHECK ("status" IN ('new', 'scheduled', 'rejected', 'routed', 'expired'));--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0089_topic_delete_archive.sql';
