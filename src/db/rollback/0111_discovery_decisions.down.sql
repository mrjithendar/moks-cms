-- Rollback of 0111_discovery_decisions.sql (manual): the per-candidate decisions go. Topics, their sources, the runs'
-- funnels and ledgers (seo_sync_jobs.detail) are untouched; Calendar → Discovery then shows the run sentence only.
DROP TABLE IF EXISTS "seo_discovery_decisions";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0111_discovery_decisions.sql';
