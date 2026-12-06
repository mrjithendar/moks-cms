-- Manual rollback of 0080_agent_executions.sql (D-183, never applied automatically). Roll the app back first: the SEO
-- agent stops writing execution rows once the table is gone (it checks for the table and logs once).
DROP INDEX IF EXISTS "seo_agent_executions_failed";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_agent_executions_run";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_agent_executions_agent_started";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_agent_executions";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0080_agent_executions.sql';
