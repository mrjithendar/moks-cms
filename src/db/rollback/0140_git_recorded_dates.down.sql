-- Rollback of 0140_git_recorded_dates.sql (D-437): puts back the time each recorded Git item and its "published" event
-- had before (kept in brief.recorded_at and detail.recorded_at). Nothing else changes.
UPDATE "seo_calendar_events" e
SET "at" = (e."detail" ->> 'recorded_at')::timestamptz, "detail" = e."detail" - 'recorded_at'
FROM "seo_editorial_calendar" c
WHERE e."calendar_id" = c."id" AND c."brief" ->> 'git_recorded' = 'published_push' AND e."actor" = 'git'
  AND e."detail" ? 'recorded_at';--> statement-breakpoint
UPDATE "seo_editorial_calendar" c
SET "pipeline_at" = (c."brief" ->> 'recorded_at')::timestamptz, "brief" = c."brief" - 'recorded_at'
WHERE c."brief" ->> 'git_recorded' = 'published_push' AND c."brief" ? 'recorded_at';--> statement-breakpoint
DELETE FROM schema_migrations WHERE name = '0140_git_recorded_dates.sql';
