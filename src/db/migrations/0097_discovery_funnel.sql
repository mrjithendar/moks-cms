-- D-304 (docs/seo/decisions/D-304-discovery-funnel.md, KAN-12): Editorial → Discovery reads each discovery run's new
-- topics by the run that found them (seo_topic_candidates.first_run_id). The run's own funnel is kept in its
-- seo_sync_jobs row (detail.funnel): no new column. Nothing else changes.
-- Rollback: src/db/rollback/0097_discovery_funnel.down.sql (manual).
CREATE INDEX IF NOT EXISTS "seo_topic_candidates_first_run_idx" ON "seo_topic_candidates" ("first_run_id");
