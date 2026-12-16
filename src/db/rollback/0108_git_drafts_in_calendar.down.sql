-- Manual rollback of 0108_git_drafts_in_calendar.sql (D-366). Deletes the calendar items the migration added that are
-- still parked (no images or checks started: no git_import draft row), with their history (seo_calendar_events cascade)
-- and the topics the editorial tick linked to them (calendar-topics.ts, selected_by 'calendar'). The posts are not
-- touched: they stay drafts in Admin → Posts, as before the migration. An item someone prepared since ("Add images and
-- check", or a push of its file) is kept: list them first with
--   select id, title, pipeline_state from seo_editorial_calendar where brief ->> 'git_parked' = 'migration_0108';
-- Run after the code that parks drafts is rolled back, or the content sync parks new ones again.
DELETE FROM "seo_topic_candidates" t USING "seo_editorial_calendar" c
WHERE t.calendar_id = c.id AND t.selected_by = 'calendar'
  AND c.brief ->> 'git_parked' = 'migration_0108' AND c.pipeline_state IN ('calendar_created', 'topic_selected')
  AND NOT EXISTS (SELECT 1 FROM "seo_drafts" d WHERE d.calendar_id = c.id AND d.kind = 'git_import');
--> statement-breakpoint
DELETE FROM "seo_editorial_calendar" c
WHERE c.brief ->> 'git_parked' = 'migration_0108' AND c.pipeline_state IN ('calendar_created', 'topic_selected')
  AND NOT EXISTS (SELECT 1 FROM "seo_drafts" d WHERE d.calendar_id = c.id AND d.kind = 'git_import');
--> statement-breakpoint
DELETE FROM schema_migrations WHERE name = '0108_git_drafts_in_calendar.sql';
