-- Rollback of 0093_outcome_sources.sql (manual). Rows take the raw brief source again, as they were recorded before.
UPDATE "seo_topic_outcomes" o SET "source" = nullif(c."brief" ->> 'source', ''), "updated_at" = now()
FROM "seo_editorial_calendar" c
WHERE c."id" = o."calendar_id";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0093_outcome_sources.sql';
