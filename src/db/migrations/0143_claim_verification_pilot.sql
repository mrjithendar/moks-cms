-- KAN-238: the claim verification pilot (lib/editorial/claim-pilot.ts). Default off (CLAIM_VERIFICATION_PILOT).
-- seo_claim_pilot_drafts: the drafts an editor opted into the pilot from their review page, one row per draft. While a
--   draft's row exists its Calendar item is not published (publicationEligibility, "claim_pilot"); End pilot deletes it.
-- seo_claim_verifications: each result claim_verification_flow reported for a draft (CrewAI verification step, claims
--   checked against the knowledge base through moks-rag's claim verifier), bound to the draft revision it checked
--   ("sha256:" + the hex SHA-256 of the draft's body_mdx). Kept when the pilot ends; deleted with the draft.
-- Additive only: no existing table or row changes. Rollback: src/db/rollback/0143_claim_verification_pilot.down.sql.
CREATE TABLE IF NOT EXISTS "seo_claim_pilot_drafts" (
  "draft_id" uuid PRIMARY KEY REFERENCES "seo_drafts"("id") ON DELETE CASCADE,
  "opted_in_by" text,
  "opted_in_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_claim_verifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "draft_id" uuid NOT NULL REFERENCES "seo_drafts"("id") ON DELETE CASCADE,
  "revision" text NOT NULL,
  "status" text NOT NULL,
  "verifier" text,
  "model" text,
  "run_id" text,
  "request_id" text,
  "claims" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "summary" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "latency_ms" integer,
  "llm_calls" integer,
  "tokens" integer,
  "cost_usd" numeric(12, 6),
  "error" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "seo_claim_verifications_status_check" CHECK ("status" IN ('complete', 'partial', 'unavailable', 'timeout', 'disabled', 'error'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_claim_verifications_draft_idx" ON "seo_claim_verifications" ("draft_id", "created_at" DESC);
