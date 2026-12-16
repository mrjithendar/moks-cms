-- Manual rollback of 0117_cost_attribution_indexes.sql (KAN-159, D-394): drops the two indexes it added. Nothing else
-- changes; the cost views keep working, only slower on large tables.
DROP INDEX IF EXISTS "seo_flow_runs_parent_run";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_drafts_calendar_idx";
