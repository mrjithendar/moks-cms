-- KAN-213 / D-418 (docs/seo/decisions/D-418-lab-experiment-lifecycle.md): one row per execution of an approved cloud
-- experiment: the approval and digests it ran under, its own remote state key, the lease of the worker running it,
-- the lifecycle phase and outcome, the sanitised inventory before and after, the evidence, and the actual timestamps
-- of apply, workload, destroy and verification. One run per experiment and approval (unique), so a duplicate
-- execution finds the existing run instead of applying twice; a run whose worker died is taken over by a new lease and
-- goes straight to cleanup. Resources themselves stay in lab_cloud_resource (Phase 31). It holds no credential.
-- Rollback: switch provisioning off (LAB_CLOUD_PROVISIONING=off or the Lab page kill switch): no new apply starts and
-- cleanup keeps running. Only once every run is verified clean: src/db/rollback/0128_lab_experiment_run.down.sql.
CREATE TABLE IF NOT EXISTS "lab_experiment_run" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "experiment_id" text NOT NULL REFERENCES "lab_experiment"("experiment_id") ON DELETE RESTRICT,
  "account_id" uuid NOT NULL REFERENCES "lab_cloud_account"("id") ON DELETE RESTRICT,
  "approval_id" uuid NOT NULL REFERENCES "lab_infra_approval"("id") ON DELETE RESTRICT,
  "region" text NOT NULL,
  "source_digest" text NOT NULL,
  "plan_digest" text,
  "state_bucket" text NOT NULL,
  "state_key" text NOT NULL,
  "phase" text DEFAULT 'claimed' NOT NULL,
  "outcome" text,
  "lease_owner" text NOT NULL,
  "lease_expires_at" timestamp with time zone NOT NULL,
  "takeovers" integer DEFAULT 0 NOT NULL,
  "cancel_requested_at" timestamp with time zone,
  "cancel_requested_by" text,
  "inventory_before" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "inventory_after" jsonb,
  "evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "destroy_attempts" integer DEFAULT 0 NOT NULL,
  "error" text,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "apply_started_at" timestamp with time zone,
  "applied_at" timestamp with time zone,
  "workload_started_at" timestamp with time zone,
  "workload_ended_at" timestamp with time zone,
  "destroy_started_at" timestamp with time zone,
  "destroyed_at" timestamp with time zone,
  "verified_at" timestamp with time zone,
  "created_by" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_experiment_run_phase_check" CHECK ("phase" IN ('claimed', 'applying', 'running', 'destroying', 'verifying', 'completed', 'cleanup_failed')),
  CONSTRAINT "lab_experiment_run_outcome_check" CHECK ("outcome" IS NULL OR "outcome" IN ('succeeded', 'failed', 'timeout', 'cancelled', 'partial_apply', 'crashed')),
  CONSTRAINT "lab_experiment_run_digests" CHECK ("source_digest" ~ '^[0-9a-f]{64}$' AND ("plan_digest" IS NULL OR "plan_digest" ~ '^[0-9a-f]{64}$')),
  CONSTRAINT "lab_experiment_run_state_key" CHECK ("state_key" = 'experiments/' || "experiment_id" || '/terraform.tfstate'),
  CONSTRAINT "lab_experiment_run_completed" CHECK ("phase" <> 'completed' OR ("outcome" IS NOT NULL AND "verified_at" IS NOT NULL))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_experiment_run_once" ON "lab_experiment_run" ("experiment_id", "approval_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_experiment_run_one_open" ON "lab_experiment_run" ("experiment_id") WHERE "phase" NOT IN ('completed', 'cleanup_failed');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_experiment_run_account" ON "lab_experiment_run" ("account_id", "phase");
