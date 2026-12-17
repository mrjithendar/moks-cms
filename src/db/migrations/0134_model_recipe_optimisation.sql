-- KAN-220 / D-425 (docs/seo/decisions/D-425-model-recipe-optimisation.md): validate model and recipe optimisation
-- recommendations against a pinned baseline. Additive only: four new tables, nothing existing changes, nothing here
-- calls a provider, starts an evaluation or spends anything.
-- model_opt_baseline is the pinned configuration (model, prompt, toolchain, region, resource size) of a task family,
--   versioned: a promotion or a reversal adds a version and marks the previous one superseded; no row is ever deleted,
--   so every model reference a family has used stays on record.
-- model_opt_measurement is a recorded set of paired measurements (the same equivalent tasks and held-out cases for the
--   pinned baseline and one candidate), stored once per content digest and never changed: the comparison evidence.
-- model_opt_recommendation is a qualified candidate an admin put up for review, with the comparison snapshot it was
--   proposed on; only a person approves or rejects it (the CHECKs refuse an approval of anything not qualified and a
--   rejection without a reason).
-- model_opt_rollout is the versioned change request an approved recommendation becomes: prepared, applied through the
--   family's existing configuration owner (runtime settings, or a reviewed pull request recorded by reference),
--   promoted to the new pinned version, or reversed / stopped (the pinned configuration restored). One open rollout
--   per family.
-- Rollback (the ticket's): MODEL_OPT_TRIALS off (the default) stops candidate trials; Stop trials and restore pinned
-- reverses every open rollout; measurements, recommendations and rollouts are kept as evidence. Schema rollback:
-- src/db/rollback/0134_model_recipe_optimisation.down.sql.
CREATE TABLE IF NOT EXISTS "model_opt_baseline" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "family" text NOT NULL,
  "version" integer NOT NULL,
  "config" jsonb NOT NULL,
  "config_digest" text NOT NULL,
  "source" text NOT NULL,
  "reason" text NOT NULL,
  "rollout_id" uuid,
  "pinned_by" text NOT NULL,
  "pinned_at" timestamp with time zone DEFAULT now() NOT NULL,
  "superseded_at" timestamp with time zone,
  CONSTRAINT "model_opt_baseline_family_check" CHECK ("family" ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  CONSTRAINT "model_opt_baseline_version_check" CHECK ("version" >= 1),
  CONSTRAINT "model_opt_baseline_digest_check" CHECK ("config_digest" ~ '^sha256:[0-9a-f]{64}$'),
  CONSTRAINT "model_opt_baseline_source_check" CHECK ("source" IN ('initial', 'promotion', 'reversal'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "model_opt_baseline_version" ON "model_opt_baseline" ("family", "version");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "model_opt_baseline_pinned" ON "model_opt_baseline" ("family") WHERE "superseded_at" IS NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "model_opt_measurement" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "family" text NOT NULL,
  "label" text NOT NULL,
  "source" text NOT NULL,
  "baseline_config" jsonb NOT NULL,
  "baseline_digest" text NOT NULL,
  "candidate_config" jsonb NOT NULL,
  "candidate_digest" text NOT NULL,
  "pairs" jsonb NOT NULL,
  "pair_count" integer NOT NULL,
  "content_digest" text NOT NULL,
  "recorded_by" text NOT NULL,
  "recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "model_opt_measurement_label_check" CHECK ("label" ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  CONSTRAINT "model_opt_measurement_digests_check" CHECK ("baseline_digest" ~ '^sha256:[0-9a-f]{64}$' AND "candidate_digest" ~ '^sha256:[0-9a-f]{64}$' AND "content_digest" ~ '^sha256:[0-9a-f]{64}$'),
  CONSTRAINT "model_opt_measurement_pairs_check" CHECK ("pair_count" >= 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "model_opt_measurement_once" ON "model_opt_measurement" ("content_digest");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "model_opt_measurement_family" ON "model_opt_measurement" ("family", "recorded_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "model_opt_recommendation" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "family" text NOT NULL,
  "baseline_version" integer NOT NULL,
  "measurement_id" uuid NOT NULL REFERENCES "model_opt_measurement"("id"),
  "candidate_config" jsonb NOT NULL,
  "candidate_digest" text NOT NULL,
  "state" text NOT NULL,
  "result" jsonb NOT NULL,
  "thresholds_version" text NOT NULL,
  "status" text DEFAULT 'proposed' NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "reviewed_by" text,
  "reviewed_at" timestamp with time zone,
  "review_reason" text,
  CONSTRAINT "model_opt_recommendation_state_check" CHECK ("state" IN ('qualified', 'rejected', 'insufficient_sample', 'needs_evidence', 'no_benefit', 'stale_baseline')),
  CONSTRAINT "model_opt_recommendation_status_check" CHECK ("status" IN ('proposed', 'approved', 'rejected', 'superseded')),
  CONSTRAINT "model_opt_recommendation_approved_check" CHECK ("status" <> 'approved' OR ("state" = 'qualified' AND "reviewed_by" IS NOT NULL AND "reviewed_at" IS NOT NULL)),
  CONSTRAINT "model_opt_recommendation_rejected_check" CHECK ("status" <> 'rejected' OR ("reviewed_by" IS NOT NULL AND length(coalesce("review_reason", '')) >= 5))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "model_opt_recommendation_family" ON "model_opt_recommendation" ("family", "created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "model_opt_recommendation_open" ON "model_opt_recommendation" ("measurement_id", "baseline_version") WHERE "status" IN ('proposed', 'approved');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "model_opt_rollout" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "recommendation_id" uuid NOT NULL REFERENCES "model_opt_recommendation"("id"),
  "family" text NOT NULL,
  "from_version" integer NOT NULL,
  "from_config" jsonb NOT NULL,
  "to_config" jsonb NOT NULL,
  "owner_kind" text NOT NULL,
  "owner_ref" text NOT NULL,
  "stage" text DEFAULT 'prepared' NOT NULL,
  "prior_value" text,
  "applied_value" text,
  "change_ref" text,
  "revert_ref" text,
  "history" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "model_opt_rollout_stage_check" CHECK ("stage" IN ('prepared', 'applied', 'promoted', 'reversed', 'stopped')),
  CONSTRAINT "model_opt_rollout_owner_check" CHECK ("owner_kind" IN ('runtime_setting', 'git'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "model_opt_rollout_open" ON "model_opt_rollout" ("family") WHERE "stage" IN ('prepared', 'applied');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "model_opt_rollout_recommendation" ON "model_opt_rollout" ("recommendation_id");
