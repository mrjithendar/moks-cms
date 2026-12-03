-- Manual rollback of 0053_seo_x_topic_counts.sql (never applied automatically). The stored X topic counts are lost;
-- calendar ideas the job added stay on the calendar.
DROP TABLE IF EXISTS "seo_x_topic_counts";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0053_seo_x_topic_counts.sql';
