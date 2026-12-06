-- Rollback of 0082_find_topics_hourly.sql (manual). Back to every minute, only where the schedule is still the hourly one
-- the migration set (an admin's own cron stays).
UPDATE "seo_flow_schedules" SET "cron" = '* * * * *', "armed_at" = now(), "updated_at" = now(), "updated_by" = 'rollback 0082'
  WHERE "name" = 'find-content-topics' AND "cron" = '0 * * * *';--> statement-breakpoint
UPDATE "seo_flow_schedules" SET "default_cron" = '* * * * *'
  WHERE "name" = 'find-content-topics' AND "default_cron" = '0 * * * *';--> statement-breakpoint
UPDATE "seo_flow_schedules" SET "description" = 'Topic discovery every minute: each source is asked only when its own interval has passed (Topic discovery settings).'
  WHERE "name" = 'find-content-topics' AND "description" = 'Topic discovery every hour: each source is asked only when its own interval has passed (Topic discovery settings).';--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0082_find_topics_hourly.sql';
