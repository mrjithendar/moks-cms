-- KAN-206 / D-411 (docs/seo/decisions/D-411-flow-recovery-and-stage-replay.md): recover interrupted workflows and replay
-- failed stages safely. Additive only: one new table, two nullable columns on lab_signed_evidence.
-- seo_flow_stage_checkpoints: one row per stage attempt of a flow run that runs its stages through the agent's stage
-- ledger (seo-agent app/workflows/stages.py), written and read by the web app only (src/lib/editorial/stage-checkpoints.ts,
-- callback POST /flows/stage-checkpoints), like D-391's research checkpoints (seo_flow_checkpoints, unchanged).
--   lineage          run:<run id>; a person's retry or a stage replay continues the lineage of the run it repeats
--   input_digest     sha256 of everything the stage read: a resume reuses the stage only while it is the same
--   idempotency_key  the key of the stage's side effect; one committed row per key (the partial unique index), so a
--                    callback delivered twice or a retried attempt never records the effect twice
--   effect           the kind of side effect (draft, upload, publish, lab_callback ...), null for a pure stage
--   status           started -> committed | uncertain (a person reconciles it) -> reconciled | invalidated (inputs
--                    changed, a replay, or the effect was shown not to have happened). Rows are never deleted.
-- lab_signed_evidence.invalidated_at / invalidated_reason: Lab evidence of an article whose stages were invalidated by
-- changed inputs or a replay is marked, not deleted; the evidence readers leave marked rows out.
-- Nothing reads the new table unless FLOW_RECOVERY is on in the agent or an admin replays a stage.
-- Rollback: src/db/rollback/0122_flow_recovery.down.sql (manual). The agent then works as before D-411 (set
-- FLOW_RECOVERY=false first: the ledger callbacks would fail and the runs with them).
CREATE TABLE IF NOT EXISTS "seo_flow_stage_checkpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lineage" text NOT NULL CHECK (char_length("lineage") BETWEEN 1 AND 120),
	"run_id" text NOT NULL CHECK (char_length("run_id") BETWEEN 1 AND 80),
	"stage" text NOT NULL CHECK ("stage" ~ '^[a-z0-9_.:-]{1,80}$'),
	"stage_order" integer DEFAULT 0 NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL CHECK ("attempt" >= 1),
	"input_digest" text NOT NULL CHECK ("input_digest" ~ '^[0-9a-f]{64}$'),
	"idempotency_key" text CHECK ("idempotency_key" IS NULL OR char_length("idempotency_key") BETWEEN 1 AND 200),
	"effect" text CHECK ("effect" IS NULL OR "effect" ~ '^[a-z0-9_]{1,40}$'),
	"article_id" text,
	"output_ref" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'started' NOT NULL CHECK ("status" IN ('started', 'committed', 'uncertain', 'reconciled', 'invalidated')),
	"invalidated_reason" text,
	"invalidated_at" timestamp with time zone,
	"resolved_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_flow_stage_checkpoints_attempt_idx" ON "seo_flow_stage_checkpoints" ("lineage", "stage", "run_id", "attempt");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_flow_stage_checkpoints_lineage_idx" ON "seo_flow_stage_checkpoints" ("lineage", "stage_order", "created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_flow_stage_checkpoints_one_effect_idx" ON "seo_flow_stage_checkpoints" ("idempotency_key") WHERE "idempotency_key" IS NOT NULL AND "status" = 'committed';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_flow_stage_checkpoints_uncertain_idx" ON "seo_flow_stage_checkpoints" ("updated_at") WHERE "status" = 'uncertain';--> statement-breakpoint
ALTER TABLE "lab_signed_evidence" ADD COLUMN IF NOT EXISTS "invalidated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "lab_signed_evidence" ADD COLUMN IF NOT EXISTS "invalidated_reason" text;
