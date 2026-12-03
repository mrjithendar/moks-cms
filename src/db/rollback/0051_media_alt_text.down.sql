-- Manual rollback of 0051_media_alt_text.sql (never applied automatically). Images keep the alt text that was
-- accepted; only the review queue (suggestions waiting, and the record of decided ones) and the bulk runs are lost.
-- Remove the media_alt_text jobs too, or a worker of the older release logs "no handler" for each.
DELETE FROM "job" WHERE "kind" = 'media_alt_text' AND "status" IN ('queued', 'running');--> statement-breakpoint
DROP TABLE IF EXISTS "media_alt_suggestion";--> statement-breakpoint
DROP TABLE IF EXISTS "media_alt_run";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0051_media_alt_text.sql';
