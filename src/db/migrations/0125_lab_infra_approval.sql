-- KAN-209 / D-414 (docs/seo/decisions/D-414-lab-infra-policy-and-plan-approvals.md): approvals of Lab infrastructure
-- plans. Additive only: one new table. Each row binds one Terraform plan (its digest), the source it came from (its
-- digest), an account, a region, an experiment, the policy bundle version and the resource limits to one decision.
-- Whoever authored the plan cannot approve it (CHECK); an approval lasts at most 24 hours (CHECK); the raw plan is not
-- stored, only a sanitised diff and the policy's reasons. The apply gate (src/lib/lab-cloud/apply-gate.ts) checks all
-- of it again immediately before apply. Rollback: src/db/rollback/0125_lab_infra_approval.down.sql (drops the table;
-- with no approval nothing can be applied, cleanup does not depend on it).
CREATE TABLE IF NOT EXISTS "lab_infra_approval" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "account_id" uuid NOT NULL REFERENCES "lab_cloud_account"("id") ON DELETE RESTRICT,
  "region" text NOT NULL,
  "experiment_id" text NOT NULL,
  "source_digest" text NOT NULL,
  "plan_digest" text NOT NULL,
  "policy_version" text NOT NULL,
  "limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "public_routes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "decision" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "diff" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "authored_by" text NOT NULL,
  "approved_by" text,
  "approved_at" timestamp with time zone,
  "expires_at" timestamp with time zone,
  "invalidated_at" timestamp with time zone,
  "invalidated_reason" text,
  "applied_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_infra_approval_status_check" CHECK ("status" IN ('pending', 'denied', 'approved', 'invalidated', 'applied')),
  CONSTRAINT "lab_infra_approval_digests" CHECK ("source_digest" ~ '^[0-9a-f]{64}$' AND "plan_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "lab_infra_approval_separate_approver" CHECK ("approved_by" IS NULL OR "approved_by" <> "authored_by"),
  CONSTRAINT "lab_infra_approval_approved" CHECK ("status" NOT IN ('approved', 'applied') OR ("approved_by" IS NOT NULL AND "approved_at" IS NOT NULL AND "expires_at" IS NOT NULL AND "expires_at" <= "approved_at" + interval '24 hours')),
  CONSTRAINT "lab_infra_approval_invalidated" CHECK ("status" <> 'invalidated' OR "invalidated_reason" IS NOT NULL)
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_infra_approval_one_open" ON "lab_infra_approval" ("experiment_id", "plan_digest") WHERE "status" IN ('pending', 'approved');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_infra_approval_created" ON "lab_infra_approval" ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_infra_approval_account" ON "lab_infra_approval" ("account_id", "status");
