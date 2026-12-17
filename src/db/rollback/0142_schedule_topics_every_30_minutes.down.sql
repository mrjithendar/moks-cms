-- Rollback of 0142_schedule_topics_every_30_minutes.sql (manual): removes the built-in 30-minute schedule the migration
-- added (whatever cron an admin gave it since). Scheduling still starts after topic discovery and validation through
-- the existing event triggers. A schedule an admin made for schedule_topic_flow is not built in and stays. Topics
-- already scheduled keep their dates.
DELETE FROM "seo_flow_schedules" WHERE "name" = 'schedule-topics' AND "builtin";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0142_schedule_topics_every_30_minutes.sql';
