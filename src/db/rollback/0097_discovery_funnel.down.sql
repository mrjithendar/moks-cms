-- Rollback of 0097_discovery_funnel.sql (manual): Editorial → Discovery still works, reading topics without the index.
DROP INDEX IF EXISTS "seo_topic_candidates_first_run_idx";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0097_discovery_funnel.sql';
