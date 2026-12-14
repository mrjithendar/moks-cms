-- Rollback of 0094_post_reverify.sql (manual): the schedule row and the re-verification table. Live posts are untouched.
DELETE FROM "seo_flow_schedules" WHERE "name" = 'reverify-published-posts' AND "builtin";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_post_reverify";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0094_post_reverify.sql';
