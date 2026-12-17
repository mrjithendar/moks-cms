-- KAN-211 / D-416 (docs/seo/decisions/D-416-lab-cloud-experiment-planner.md): designed cloud experiments and the stage
-- jobs started for them. Additive only: two new tables, nothing existing changes. lab_experiment keeps the compiled
-- specification (recipe, question, hypothesis, controls, matrix, repeats, tools, capabilities, quotas, identity,
-- region, budget, deadline, evidence, teardown owner), its digest, the last prerequisite checks and the waiting
-- reasons with their remedies, and the digest the owner approved. It holds no secret and no credential. A real-cloud
-- experiment is AWS only (CHECK); emulator runs are in-cluster Lab checks and never stored here.
-- lab_experiment_stage is the queue entry a resume creates: one per experiment, specification digest and stage
-- (unique key), so resuming twice never starts a second job. Nothing here provisions anything.
-- Rollback: switch cloud planning off (LAB_CLOUD_PLANNING=off): drafts, plans and waiting reasons stay and nothing
-- starts. Only if the tables themselves must go: src/db/rollback/0127_lab_experiment.down.sql.
CREATE TABLE IF NOT EXISTS "lab_experiment" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "experiment_id" text NOT NULL,
  "title" text NOT NULL,
  "recipe_id" text NOT NULL,
  "recipe_version" integer NOT NULL,
  "calendar_item_id" text,
  "provider" text DEFAULT 'aws' NOT NULL,
  "account_id" uuid REFERENCES "lab_cloud_account"("id") ON DELETE RESTRICT,
  "region" text NOT NULL,
  "spec" jsonb NOT NULL,
  "spec_digest" text NOT NULL,
  "status" text DEFAULT 'draft' NOT NULL,
  "checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "reason_fingerprint" text,
  "notified_fingerprint" text,
  "notified_at" timestamp with time zone,
  "last_probed_at" timestamp with time zone,
  "approved_digest" text,
  "approved_by" text,
  "approved_at" timestamp with time zone,
  "queued_at" timestamp with time zone,
  "teardown_owner" text NOT NULL,
  "deadline" timestamp with time zone NOT NULL,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_by" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_experiment_id_format" CHECK ("experiment_id" ~ '^[a-z0-9][a-z0-9-]{2,47}$'),
  CONSTRAINT "lab_experiment_real_cloud" CHECK ("provider" = 'aws' AND "spec"->'target'->>'kind' = 'real-cloud' AND "spec"->'target'->>'provider' = 'aws'),
  CONSTRAINT "lab_experiment_status_check" CHECK ("status" IN ('draft', 'waiting_for_prerequisites', 'ready_for_approval', 'approved', 'queued', 'cancelled')),
  CONSTRAINT "lab_experiment_digest" CHECK ("spec_digest" ~ '^[0-9a-f]{64}$' AND ("approved_digest" IS NULL OR "approved_digest" ~ '^[0-9a-f]{64}$')),
  CONSTRAINT "lab_experiment_approved" CHECK ("status" NOT IN ('approved', 'queued') OR ("approved_digest" IS NOT NULL AND "approved_by" IS NOT NULL AND "approved_at" IS NOT NULL)),
  CONSTRAINT "lab_experiment_teardown_owner" CHECK (length(trim("teardown_owner")) >= 3)
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_experiment_one_id" ON "lab_experiment" ("experiment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_experiment_status" ON "lab_experiment" ("status", "updated_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_experiment_stage" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "experiment_id" text NOT NULL REFERENCES "lab_experiment"("experiment_id") ON DELETE RESTRICT,
  "stage" text NOT NULL,
  "spec_digest" text NOT NULL,
  "idempotency_key" text NOT NULL,
  "status" text DEFAULT 'queued' NOT NULL,
  "detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_experiment_stage_stage_check" CHECK ("stage" IN ('generate', 'provision', 'measure', 'teardown', 'analyse', 'media', 'bundle', 'evidence')),
  CONSTRAINT "lab_experiment_stage_status_check" CHECK ("status" IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  CONSTRAINT "lab_experiment_stage_digest" CHECK ("spec_digest" ~ '^[0-9a-f]{64}$')
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_experiment_stage_once" ON "lab_experiment_stage" ("idempotency_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_experiment_stage_experiment" ON "lab_experiment_stage" ("experiment_id", "created_at");
