-- Phase 14 SERP features beyond the AI Overview (docs/seo/decisions/D-358-serp-features-and-actions.md).
-- seo_serp_ranks.owned_features: the results-page features (featured snippet, people also ask, videos, ...) whose
--   result links to this site, from the same rank check (lib/seo-intel/serp-features.ts ownedFeatures). Rows written
--   before this column read as owning none. No row is rewritten; no extra DataForSEO request is made.
-- Rolling deploy: a rank job on the old code does not write the column; its rows keep the default.
-- Rollback: src/db/rollback/0106_serp_owned_features.down.sql (manual).
ALTER TABLE "seo_serp_ranks" ADD COLUMN IF NOT EXISTS "owned_features" jsonb DEFAULT '[]'::jsonb NOT NULL;
