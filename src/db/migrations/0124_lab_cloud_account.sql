-- KAN-208 / D-413 (docs/seo/decisions/D-413-lab-cloud-sandbox-accounts-and-federation.md): cloud sandbox accounts for
-- the Lab and the short-lived sessions issued for them. Additive only: three new tables, nothing existing changes.
-- lab_cloud_account holds no secret: a provider, the account's public id (an AWS account is 12 digits), the regions
-- and tenant it serves, and the reference (an IAM role ARN) of the trust policy the broker assumes. Only an approved
-- AWS sandbox account can be enabled (CHECKs below); Azure and GCP are recorded as unsupported. lab_cloud_session
-- records each issued session (experiment, session name, expiry), never its credentials. lab_cloud_revocation stops
-- new sessions for an experiment. Rollback: src/db/rollback/0124_lab_cloud_account.down.sql (drops the three tables;
-- no session can then be issued, which is the safe state).
CREATE TABLE IF NOT EXISTS "lab_cloud_account" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "provider" text NOT NULL,
  "account_ref" text NOT NULL,
  "regions" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "scope" text NOT NULL,
  "trust_ref" text,
  "status" text DEFAULT 'pending' NOT NULL,
  "is_sandbox" boolean DEFAULT true NOT NULL,
  "approved_by" text,
  "approved_at" timestamp with time zone,
  "connection_status" text DEFAULT 'unknown' NOT NULL,
  "connection_detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "last_checked_at" timestamp with time zone,
  "revoked_by" text,
  "revoked_at" timestamp with time zone,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_by" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_cloud_account_provider_check" CHECK ("provider" IN ('aws', 'azure', 'gcp')),
  CONSTRAINT "lab_cloud_account_status_check" CHECK ("status" IN ('pending', 'enabled', 'disabled', 'revoked')),
  CONSTRAINT "lab_cloud_account_connection_check" CHECK ("connection_status" IN ('unknown', 'ok', 'trust_missing', 'identity_mismatch', 'production_account', 'unsupported', 'error')),
  CONSTRAINT "lab_cloud_account_sandbox_only" CHECK ("is_sandbox" = true),
  CONSTRAINT "lab_cloud_account_aws_ref" CHECK ("provider" <> 'aws' OR "account_ref" ~ '^[0-9]{12}$'),
  CONSTRAINT "lab_cloud_account_enabled_approved" CHECK ("status" <> 'enabled' OR ("provider" = 'aws' AND "approved_by" IS NOT NULL AND "approved_at" IS NOT NULL AND "trust_ref" IS NOT NULL)),
  CONSTRAINT "lab_cloud_account_revoked_at" CHECK ("status" <> 'revoked' OR "revoked_at" IS NOT NULL)
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_cloud_account_one_registration" ON "lab_cloud_account" ("provider", "account_ref");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_cloud_session" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "account_id" uuid NOT NULL REFERENCES "lab_cloud_account"("id") ON DELETE RESTRICT,
  "experiment_id" text NOT NULL,
  "tenant" text NOT NULL,
  "session_name" text NOT NULL,
  "region" text NOT NULL,
  "issued_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone,
  "revoked_by" text,
  CONSTRAINT "lab_cloud_session_max_hour" CHECK ("expires_at" <= "issued_at" + interval '1 hour')
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_cloud_session_experiment" ON "lab_cloud_session" ("experiment_id", "issued_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_cloud_session_account" ON "lab_cloud_session" ("account_id", "issued_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_cloud_revocation" (
  "experiment_id" text PRIMARY KEY NOT NULL,
  "reason" text NOT NULL,
  "revoked_by" text NOT NULL,
  "revoked_at" timestamp with time zone DEFAULT now() NOT NULL
);
