-- Manual rollback of 0071_editorial_feedback.sql (never applied automatically). Roll the app back first. Loses the
-- measured outcomes of calendar articles (they can be measured again from the synced Search Console and GA4 data).
DROP TABLE IF EXISTS "seo_topic_outcomes";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0071_editorial_feedback.sql';
