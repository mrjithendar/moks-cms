-- Rollback of 0104_publishing_governance.sql (manual). Run only after deploying code from before it: that code never
-- reads the table, the function, the column or brief.git_publish_rights (it then skips approval for every Git item
-- again, as D-223 did). Dropping the table loses the publication audit history; export it first if it must be kept:
--   \copy (select * from seo_publication_audit order by created_at) to 'seo_publication_audit.csv' csv header
DROP TABLE IF EXISTS "seo_publication_audit";--> statement-breakpoint
DROP FUNCTION IF EXISTS "seo_publication_audit_immutable"();--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" DROP COLUMN IF EXISTS "publish_request_text_hash";--> statement-breakpoint
DROP FUNCTION IF EXISTS "editorial_text_hash"(uuid);--> statement-breakpoint
UPDATE "seo_editorial_calendar" SET "brief" = "brief" - 'git_publish_rights' - 'git_publish_rights_from' WHERE "brief" ? 'git_publish_rights';--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0104_publishing_governance.sql';
