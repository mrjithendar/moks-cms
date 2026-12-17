-- Rollback of 0121_stage_executions.sql (KAN-205, D-410): drops the stage records. The agent stops writing them (it
-- checks the table once and records nothing without it), and the Calendar timeline shows "no stage details recorded".
-- Flow runs, steps, model calls, costs and their run ids are untouched.
DROP TABLE IF EXISTS "seo_stage_executions";--> statement-breakpoint
DROP FUNCTION IF EXISTS "seo_stage_executions_immutable"();--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0121_stage_executions.sql';
