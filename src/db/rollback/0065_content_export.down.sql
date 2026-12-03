-- Manual rollback of 0065_content_export.sql (never applied automatically). Run it only together with a rollback of the
-- code. Archives an export left under jithendar/www/tmp/exports/ in the media bucket are removed by the bucket's
-- lifecycle rule for jithendar/www/tmp/ (docs/MEDIA.md), or by hand. Queued export jobs are dropped with the table's
-- rows: delete them too, or the earlier release logs "no handler for content_export" once per job.
DELETE FROM "job" WHERE "kind" = 'content_export' AND "status" IN ('queued', 'running');--> statement-breakpoint
DROP INDEX IF EXISTS "content_export_created_idx";--> statement-breakpoint
DROP TABLE IF EXISTS "content_export";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0065_content_export.sql';
