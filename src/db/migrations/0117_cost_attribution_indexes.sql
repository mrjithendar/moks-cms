-- KAN-159 / D-394 (docs/seo/decisions/D-394-ai-cost-attribution.md): the read-only AI cost views follow a Calendar
-- item's lineage through the runs its runs started (seo_flow_runs.parent_run_id) and through its drafts
-- (seo_drafts.calendar_id). Two partial indexes so those lookups do not scan either table. Additive only: no column,
-- no data change. Rollback: src/db/rollback/0117_cost_attribution_indexes.down.sql (drops the two indexes).
CREATE INDEX IF NOT EXISTS "seo_flow_runs_parent_run" ON "seo_flow_runs" ("parent_run_id") WHERE "parent_run_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_drafts_calendar_idx" ON "seo_drafts" ("calendar_id") WHERE "calendar_id" IS NOT NULL;
