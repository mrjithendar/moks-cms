-- KAN-195 / D-408 (docs/seo/decisions/D-408-signed-lab-evidence-v3.md): signed Lab evidence v3, countersigned by the
-- CMS. One row per Lab run the CMS checked: accepted (lab signature verified by the Lab Manager, subject, freshness,
-- media and replay checked, countersigned) or rejected (with the reason). A new table only: nothing existing changes,
-- and verification records keep working without it. The partial unique index refuses a second accepted row for the
-- same Job attempt (a replay). Rollback: src/db/rollback/0120_lab_signed_evidence.down.sql (drops the table; readers
-- fall back to attestation v2).
CREATE TABLE IF NOT EXISTS "lab_signed_evidence" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "article_id" text,
  "revision_id" text,
  "job_uid" text NOT NULL,
  "attempt" integer NOT NULL,
  "target" text NOT NULL,
  "mode" text NOT NULL,
  "kind" text NOT NULL,
  "status" text NOT NULL,
  "reason" text,
  "envelope" jsonb NOT NULL,
  "envelope_sha256" text NOT NULL,
  "media" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "cms_sig" text,
  "signed_at" timestamp with time zone,
  "expires_at" timestamp with time zone,
  "countersigned_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_signed_evidence_status_check" CHECK ("status" IN ('accepted', 'rejected')),
  CONSTRAINT "lab_signed_evidence_accepted_signed" CHECK ("status" <> 'accepted' OR ("cms_sig" IS NOT NULL AND "countersigned_at" IS NOT NULL))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_signed_evidence_one_accepted_run" ON "lab_signed_evidence" ("job_uid", "attempt") WHERE "status" = 'accepted';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_signed_evidence_article" ON "lab_signed_evidence" ("article_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_signed_evidence_created" ON "lab_signed_evidence" ("created_at");
