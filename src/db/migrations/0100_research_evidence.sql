-- Phase 07 "Evidence-driven content research" (docs/seo/decisions/D-347-evidence-driven-research.md). Additive only:
-- one defaulted jsonb column on seo_editorial_research; no existing row is rewritten.
--
-- seo_editorial_research.details: the parts of a structured research brief beyond the D-179 columns: the research
--   questions and audience, the source priority order, the evidence records (which retrieved text supports which
--   claim, with its excerpt, version and retrieval time), the evidence summary and the freshness warnings (stale
--   sources, version mismatches). Briefs stored before this keep '{}' and read as "not assessed".
-- Rollback: src/db/rollback/0100_research_evidence.down.sql (manual).
ALTER TABLE "seo_editorial_research" ADD COLUMN IF NOT EXISTS "details" jsonb DEFAULT '{}'::jsonb NOT NULL;
