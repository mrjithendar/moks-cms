-- KAN-210 / D-415 (docs/seo/decisions/D-415-lab-cloud-spend-audit-and-cleanup.md): cloud spend control, an
-- append-only audit trail and the recovery of abandoned Lab resources. Additive only: five new tables and two nullable
-- columns on lab_cloud_account (quarantine). lab_cloud_budget holds each tenant's limits (no row: nothing can be
-- reserved); lab_cloud_reservation holds one reservation per experiment, taken atomically against the experiment,
-- daily and monthly limits (an unknown estimate waits for review); lab_cloud_charge holds billing lines, unique by
-- the provider's line id so a delayed or repeated line is counted once; lab_cloud_resource is the inventory of Lab
-- resources found by their tags; lab_cloud_audit is append-only (a trigger refuses UPDATE, DELETE and TRUNCATE; the
-- one update allowed is a personal-data erasure replacing the actor with "erased user", as for
-- seo_publication_audit). No credential or secret is stored. Rollback:
-- src/db/rollback/0126_lab_cloud_spend.down.sql (refuses while Lab resources are not cleaned up; keeps the audit).
ALTER TABLE "lab_cloud_account" ADD COLUMN IF NOT EXISTS "quarantined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "lab_cloud_account" ADD COLUMN IF NOT EXISTS "quarantine_reason" text;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_cloud_budget" (
  "tenant" text PRIMARY KEY NOT NULL,
  "experiment_usd" numeric(12, 4) NOT NULL,
  "daily_usd" numeric(12, 4) NOT NULL,
  "monthly_usd" numeric(12, 4) NOT NULL,
  "updated_by" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_cloud_budget_amounts_check" CHECK ("experiment_usd" >= 0 AND "daily_usd" >= 0 AND "monthly_usd" >= 0 AND "experiment_usd" <= "daily_usd" AND "daily_usd" <= "monthly_usd")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_cloud_reservation" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "experiment_id" text NOT NULL,
  "tenant" text NOT NULL,
  "account_id" uuid NOT NULL REFERENCES "lab_cloud_account"("id") ON DELETE RESTRICT,
  "approval_id" uuid REFERENCES "lab_infra_approval"("id") ON DELETE SET NULL,
  "estimate_usd" numeric(12, 4),
  "charged_usd" numeric(12, 4) DEFAULT 0 NOT NULL,
  "status" text NOT NULL,
  "reason" text,
  "max_resources" integer NOT NULL,
  "max_invocations" integer NOT NULL,
  "max_runtime_seconds" integer NOT NULL,
  "invocations" integer DEFAULT 0 NOT NULL,
  "runtime_seconds" integer DEFAULT 0 NOT NULL,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "decided_by" text,
  "ended_at" timestamp with time zone,
  CONSTRAINT "lab_cloud_reservation_status_check" CHECK ("status" IN ('reserved', 'needs_review', 'refused', 'stopped', 'released')),
  CONSTRAINT "lab_cloud_reservation_estimate_check" CHECK ("estimate_usd" IS NOT NULL OR "status" IN ('needs_review', 'refused', 'released')),
  CONSTRAINT "lab_cloud_reservation_amounts_check" CHECK (("estimate_usd" IS NULL OR "estimate_usd" >= 0) AND "charged_usd" >= 0),
  CONSTRAINT "lab_cloud_reservation_limits_check" CHECK ("max_resources" BETWEEN 1 AND 50 AND "max_invocations" BETWEEN 0 AND 1000000 AND "max_runtime_seconds" BETWEEN 1 AND 86400),
  CONSTRAINT "lab_cloud_reservation_experiment_check" CHECK ("experiment_id" ~ '^[a-z0-9][a-z0-9-]{2,47}$')
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_cloud_reservation_one_per_experiment" ON "lab_cloud_reservation" ("experiment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_cloud_reservation_tenant_created" ON "lab_cloud_reservation" ("tenant", "created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_cloud_charge" (
  "billing_line_id" text PRIMARY KEY NOT NULL,
  "account_id" uuid NOT NULL REFERENCES "lab_cloud_account"("id") ON DELETE RESTRICT,
  "tenant" text NOT NULL,
  "experiment_id" text,
  "amount_usd" numeric(12, 4) NOT NULL,
  "usage_date" date NOT NULL,
  "recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_cloud_charge_amount_check" CHECK ("amount_usd" >= 0)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_cloud_charge_experiment" ON "lab_cloud_charge" ("experiment_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_cloud_resource" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "account_id" uuid NOT NULL REFERENCES "lab_cloud_account"("id") ON DELETE RESTRICT,
  "provider_id" text NOT NULL,
  "type" text NOT NULL,
  "region" text NOT NULL,
  "experiment_id" text,
  "tags" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "ownership" text NOT NULL,
  "expires_at" timestamp with time zone,
  "state" text NOT NULL,
  "source" text NOT NULL,
  "note" text,
  "first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  CONSTRAINT "lab_cloud_resource_ownership_check" CHECK ("ownership" IN ('verified', 'partial')),
  CONSTRAINT "lab_cloud_resource_state_check" CHECK ("state" IN ('active', 'quarantined', 'unknown', 'delete_failed', 'deleted', 'gone')),
  CONSTRAINT "lab_cloud_resource_source_check" CHECK ("source" IN ('apply', 'rebuilt')),
  CONSTRAINT "lab_cloud_resource_deleted_check" CHECK ("state" NOT IN ('deleted', 'gone') OR "deleted_at" IS NOT NULL)
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_cloud_resource_one_per_id" ON "lab_cloud_resource" ("account_id", "provider_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_cloud_audit" (
  "id" bigserial PRIMARY KEY NOT NULL,
  "at" timestamp with time zone DEFAULT now() NOT NULL,
  "actor" text NOT NULL,
  "action" text NOT NULL,
  "target" text,
  "detail" jsonb DEFAULT '{}'::jsonb NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_cloud_audit_at" ON "lab_cloud_audit" ("at");--> statement-breakpoint
CREATE OR REPLACE FUNCTION "lab_cloud_audit_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."id" = OLD."id" AND NEW."at" = OLD."at" AND NEW."action" = OLD."action"
    AND NEW."target" IS NOT DISTINCT FROM OLD."target" AND NEW."detail" = OLD."detail"
    AND NEW."actor" = 'erased user' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'lab_cloud_audit is append-only: % is not allowed', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$fn$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "lab_cloud_audit_no_change" ON "lab_cloud_audit";--> statement-breakpoint
CREATE TRIGGER "lab_cloud_audit_no_change" BEFORE UPDATE OR DELETE ON "lab_cloud_audit" FOR EACH ROW EXECUTE FUNCTION "lab_cloud_audit_immutable"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "lab_cloud_audit_no_truncate" ON "lab_cloud_audit";--> statement-breakpoint
CREATE TRIGGER "lab_cloud_audit_no_truncate" BEFORE TRUNCATE ON "lab_cloud_audit" FOR EACH STATEMENT EXECUTE FUNCTION "lab_cloud_audit_immutable"();
