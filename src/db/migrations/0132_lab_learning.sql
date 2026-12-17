-- KAN-218 / D-423 (docs/seo/decisions/D-423-lab-learning-from-execution-history.md): the Lab's execution history and
-- the recipe improvement proposals drafted from it. Additive only: two new tables, nothing existing changes.
-- lab_execution_outcome is an append-only history of sanitised recipe run outcomes (no secret, no path, no token: the
-- CMS sanitises before it stores), one row per run attempt, with the digests that make two runs comparable (recipe
-- version and digest, environment, toolchain, inputs, commands) and the failure class. lab_recipe_proposal holds the
-- drafts an admin asked for, each linked to the failing runs it is about, with a reproducer and the tests to add. A
-- proposal is only ever draft, reviewed or rejected (CHECK below): nothing promotes or edits a recipe; a reviewed
-- proposal is written up as a pull request by a person. Rollback (the ticket's): LAB_LEARNING_SUGGESTIONS and
-- LAB_EVIDENCE_REUSE off, history kept. Schema rollback: src/db/rollback/0132_lab_learning.down.sql (drops both tables,
-- execution history included; export it first if it is still wanted).
CREATE TABLE IF NOT EXISTS "lab_execution_outcome" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "run_id" text NOT NULL,
  "attempt" integer DEFAULT 1 NOT NULL,
  "site" text NOT NULL,
  "recipe_id" text NOT NULL,
  "recipe_version" integer NOT NULL,
  "recipe_digest" text NOT NULL,
  "environment" text NOT NULL,
  "toolchain_digest" text NOT NULL,
  "input_digest" text NOT NULL,
  "command_digest" text,
  "outcome" text NOT NULL,
  "failure_class" text,
  "detail" text DEFAULT '' NOT NULL,
  "inputs" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "inputs_redacted" boolean DEFAULT false NOT NULL,
  "subject" text,
  "evidence_id" uuid,
  "session" text DEFAULT 'clean' NOT NULL,
  "started_at" timestamp with time zone,
  "finished_at" timestamp with time zone,
  "recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_execution_outcome_outcome_check" CHECK ("outcome" IN ('passed', 'failed', 'error', 'timeout', 'environment_unavailable', 'refused', 'paused', 'inconclusive')),
  CONSTRAINT "lab_execution_outcome_class_check" CHECK (("outcome" = 'passed') = ("failure_class" IS NULL)),
  CONSTRAINT "lab_execution_outcome_session_check" CHECK ("session" IN ('clean', 'quarantined')),
  CONSTRAINT "lab_execution_outcome_digests_check" CHECK ("recipe_digest" ~ '^sha256:[0-9a-f]{64}$' AND "toolchain_digest" ~ '^sha256:[0-9a-f]{64}$' AND "input_digest" ~ '^sha256:[0-9a-f]{64}$' AND ("command_digest" IS NULL OR "command_digest" ~ '^sha256:[0-9a-f]{64}$')),
  CONSTRAINT "lab_execution_outcome_version_check" CHECK ("recipe_version" >= 1 AND "attempt" >= 1)
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_execution_outcome_one_attempt" ON "lab_execution_outcome" ("run_id", "attempt");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_execution_outcome_recipe" ON "lab_execution_outcome" ("recipe_id", "recipe_version", "recorded_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_execution_outcome_recorded" ON "lab_execution_outcome" ("recorded_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_recipe_proposal" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "problem_key" text NOT NULL,
  "recipe_id" text NOT NULL,
  "recipe_version" integer NOT NULL,
  "recipe_digest" text NOT NULL,
  "kind" text NOT NULL,
  "failure_class" text NOT NULL,
  "title" text NOT NULL,
  "rationale" text NOT NULL,
  "change" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "reproducer" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "tests" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "outcome_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "stats" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "status" text DEFAULT 'draft' NOT NULL,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "reviewed_by" text,
  "reviewed_at" timestamp with time zone,
  "review_note" text,
  CONSTRAINT "lab_recipe_proposal_kind_check" CHECK ("kind" IN ('deterministic', 'transient')),
  CONSTRAINT "lab_recipe_proposal_status_check" CHECK ("status" IN ('draft', 'reviewed', 'rejected')),
  CONSTRAINT "lab_recipe_proposal_reviewed_check" CHECK ("status" = 'draft' OR ("reviewed_by" IS NOT NULL AND "reviewed_at" IS NOT NULL)),
  CONSTRAINT "lab_recipe_proposal_linked_check" CHECK (jsonb_typeof("outcome_ids") = 'array' AND jsonb_array_length("outcome_ids") >= 1)
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_recipe_proposal_one_draft" ON "lab_recipe_proposal" ("problem_key") WHERE "status" = 'draft';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_recipe_proposal_created" ON "lab_recipe_proposal" ("created_at");
