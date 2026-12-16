-- D-391 (docs/seo/decisions/D-391-stage-checkpoints-and-resume.md, KAN-177): stage checkpoints, so a drafting chain
-- that failed after its research finished can resume from the failed stage without researching (and paying for the
-- research model calls) again.
-- One row per finished stage output, keyed by the run lineage (calendar:<item id>), the stage (research) and the hash
-- of everything that stage read (seo-agent app/flows/checkpoints.py). A resume reuses the output only when the hash it
-- computes now is the same; when the brief, notes, feedback or Lab setting changed, the hash differs and the stage runs
-- again. Written and read by the web app only (src/lib/editorial/checkpoints.ts), through the agent's callbacks.
--   output_ref     what the stage made: {"researchId": "<seo_editorial_research.id>"}
--   run_id         the flow run that made it
--   reused_count   how many resumes used it; last_reused_* the latest
-- Additive: nothing reads it unless a person presses "Resume from failed stage". Removed with its calendar item.
-- Rollback: src/db/rollback/0114_flow_checkpoints.down.sql (manual). Resumes then research again.
CREATE TABLE IF NOT EXISTS "seo_flow_checkpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lineage" text NOT NULL CHECK (char_length("lineage") BETWEEN 1 AND 120),
	"stage" text NOT NULL CHECK ("stage" IN ('research')),
	"inputs_hash" text NOT NULL CHECK ("inputs_hash" ~ '^[0-9a-f]{64}$'),
	"output_ref" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"run_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reused_count" integer DEFAULT 0 NOT NULL,
	"last_reused_at" timestamp with time zone,
	"last_reused_run_id" text
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_flow_checkpoints_key_idx" ON "seo_flow_checkpoints" ("lineage", "stage", "inputs_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_flow_checkpoints_lineage_idx" ON "seo_flow_checkpoints" ("lineage", "stage", "created_at");
