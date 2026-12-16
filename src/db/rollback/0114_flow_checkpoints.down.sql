-- Rollback of 0114_flow_checkpoints.sql (D-391, manual). "Resume from failed stage" then finds no checkpoint and
-- answers that there is nothing to resume; Generate draft and Improve are unchanged.
DROP INDEX IF EXISTS "seo_flow_checkpoints_lineage_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_flow_checkpoints_key_idx";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_flow_checkpoints";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0114_flow_checkpoints.sql';
