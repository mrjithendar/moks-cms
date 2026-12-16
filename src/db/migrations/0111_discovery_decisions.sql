-- KAN-169 (docs/seo/decisions/D-378-discovery-candidate-decisions.md): one row per raw topic candidate of a discovery
-- run, saying what became of it and by which rule, so every rejected topic and every zero-result run can be explained.
-- Additive only: one new table, nothing existing is rewritten. Written by the discovery callbacks (saveCandidates for
-- the candidates it stores, discoveryFinish for those the flow decided itself), idempotent on (run_id, candidate_key)
-- so a replayed callback adds nothing. Kept 30 days (pruneOperationalTables, the daily retention tick).
-- decision: created | merged_into | duplicate_of | seen_before | already_covered | no_demand | unusable | over_cap |
--   source_error; target: what the decision points at (a topic id, a candidate key, an article); detail: the inputs.
-- Titles are stored as text and shown as text, never as HTML.
-- Rollback: src/db/rollback/0111_discovery_decisions.down.sql (manual).
CREATE TABLE IF NOT EXISTS "seo_discovery_decisions" (
	"run_id" text NOT NULL CHECK (char_length("run_id") BETWEEN 1 AND 100),
	"candidate_key" text NOT NULL CHECK (char_length("candidate_key") BETWEEN 1 AND 600),
	"title" text DEFAULT '' NOT NULL,
	"source" text DEFAULT '' NOT NULL,
	"decision" text NOT NULL CHECK ("decision" IN ('created', 'merged_into', 'duplicate_of', 'seen_before', 'already_covered', 'no_demand', 'unusable', 'over_cap', 'source_error')),
	"rule" text DEFAULT '' NOT NULL,
	"target" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	PRIMARY KEY ("run_id", "candidate_key")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_discovery_decisions_run_decision_idx" ON "seo_discovery_decisions" ("run_id", "decision");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_discovery_decisions_created_idx" ON "seo_discovery_decisions" ("created_at");
