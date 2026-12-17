-- Rollback of 0133_lab_cost_forecast.sql (KAN-219, D-424): drops the run cost links, the recorded invoices and their
-- lines, and the recorded forecasts. The ticket's rollback does not need this (LAB_COST_FORECAST off shows the approved
-- static estimates and keeps everything); run it only to remove the feature, after exporting the invoices if they are
-- still wanted. Nothing else changes: LiteLLM usage, Phase 31 budgets, reservations and billing lines stay as they were.
DROP TABLE IF EXISTS "lab_cost_forecast";--> statement-breakpoint
DROP TABLE IF EXISTS "lab_cost_invoice_line";--> statement-breakpoint
DROP TABLE IF EXISTS "lab_cost_invoice";--> statement-breakpoint
DROP TABLE IF EXISTS "lab_cost_run_link";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0133_lab_cost_forecast.sql';
