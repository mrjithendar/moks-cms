-- Manual rollback of 0069_editorial_discovery.sql (never applied automatically). Roll the app back first. Loses the
-- discovered topics and the X trend history; calendar entries made from them stay.
DROP TABLE IF EXISTS "seo_topic_candidates";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_trend_snapshots";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0069_editorial_discovery.sql';
