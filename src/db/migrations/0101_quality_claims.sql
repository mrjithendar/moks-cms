-- Phase 11 (D-350): claim-to-evidence records.
-- seo_quality_claims: each material factual claim a quality check run found in the article, with the evidence it was
--   matched against, its verdict (supported / contradicted / unsupported / outdated / opinion / needs_review) and how
--   sure the match is. Written by the run's rules (lib/editorial/quality/claims.ts); deleted with its run.
-- seo_quality_claim_reviews: a person's decision on a claim (accepted / rejected), by the claim's key (a hash of its
--   normalised text), so it carries over to later runs while the sentence stays the same.
-- Additive only: no existing table or row changes. Rollback: src/db/rollback/0101_quality_claims.down.sql.
CREATE TABLE IF NOT EXISTS "seo_quality_claims" (
  "id" bigserial PRIMARY KEY,
  "run_id" uuid NOT NULL REFERENCES "seo_quality_runs"("id") ON DELETE CASCADE,
  "post_id" uuid NOT NULL REFERENCES "post"("id") ON DELETE CASCADE,
  "claim_key" text NOT NULL,
  "position" integer NOT NULL,
  "section" text,
  "claim" text NOT NULL,
  "kinds" text[] NOT NULL DEFAULT '{}'::text[],
  "material" boolean NOT NULL DEFAULT true,
  "verdict" text NOT NULL,
  "confidence" text NOT NULL,
  "method" text NOT NULL,
  "reason" text NOT NULL DEFAULT '',
  "evidence_ref" text,
  "source_url" text,
  "applicable_version" text,
  "evidence" jsonb,
  "blocking" boolean NOT NULL DEFAULT false,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "seo_quality_claims_verdict_check" CHECK ("verdict" IN ('supported', 'contradicted', 'unsupported', 'outdated', 'opinion', 'needs_review')),
  CONSTRAINT "seo_quality_claims_confidence_check" CHECK ("confidence" IN ('high', 'medium', 'low')),
  CONSTRAINT "seo_quality_claims_run_key" UNIQUE ("run_id", "claim_key")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_quality_claims_run_idx" ON "seo_quality_claims" ("run_id", "position");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_quality_claim_reviews" (
  "id" bigserial PRIMARY KEY,
  "post_id" uuid NOT NULL REFERENCES "post"("id") ON DELETE CASCADE,
  "claim_key" text NOT NULL,
  "decision" text NOT NULL,
  "note" text,
  "decided_by" text NOT NULL,
  "decided_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "seo_quality_claim_reviews_decision_check" CHECK ("decision" IN ('accepted', 'rejected')),
  CONSTRAINT "seo_quality_claim_reviews_post_key" UNIQUE ("post_id", "claim_key")
);
