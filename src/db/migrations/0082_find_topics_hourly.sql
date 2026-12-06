-- find_content_topics_flow (D-185) runs once an hour instead of every minute: each run starts a pod (~16 s) even when no
-- source is due, and the shortest per-source interval is 60 minutes. Only the seeded row of migration 0075 is changed: a
-- schedule an admin already edited (another cron, a description of their own) keeps what they set. The built-in default
-- ("Reset" in AI & automation → Schedules) moves with it. armed_at moves too, so the first hourly slot is the next one.
UPDATE "seo_flow_schedules" SET "cron" = '0 * * * *', "armed_at" = now(), "updated_at" = now(), "updated_by" = 'migration 0082'
  WHERE "name" = 'find-content-topics' AND "cron" = '* * * * *';--> statement-breakpoint
UPDATE "seo_flow_schedules" SET "default_cron" = '0 * * * *'
  WHERE "name" = 'find-content-topics' AND "default_cron" = '* * * * *';--> statement-breakpoint
UPDATE "seo_flow_schedules" SET "description" = 'Topic discovery every hour: each source is asked only when its own interval has passed (Topic discovery settings).'
  WHERE "name" = 'find-content-topics' AND "description" = 'Topic discovery every minute: each source is asked only when its own interval has passed (Topic discovery settings).';
