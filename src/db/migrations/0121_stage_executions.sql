-- KAN-205 / D-410 (docs/seo/decisions/D-410-article-lineage-and-stage-references.md): one immutable record per flow
-- stage and attempt, so an editor can reconstruct one article revision from discovery through publication and
-- re-verification. Written by the SEO agent when a stage (a flow step) ends, whatever the outcome
-- (seo-agent/app/lineage.py), and read by the Calendar timeline (src/lib/editorial/lineage.ts).
--   article_id, revision_id, calendar_id   the post, the draft and the Calendar item the stage worked on (when known)
--   run_id, stage, attempt                 the flow run, its step and the run's attempt (D-176): unique together, so a
--                                          retried stage is a new attempt row with the same lineage, and a replayed
--                                          write of the same attempt adds nothing (its spend is counted once)
--   prompt_version, prompt_sha256          the first prompt reference; prompt_refs holds every {version, sha256} the
--                                          stage's model calls used (sha256 of the system prompt, never its text)
--   skill_refs                             [{name, version, sha256}] of the skills its agents got
--   models, model_aliases                  what LiteLLM answered with, and the aliases asked for
--   config_sha256                          sha256 of the canonical JSON of the stage's effective configuration
--   recipe_sha256                          the Lab recipe's digest, for a Lab stage
--   cost_usd, cost_source                  the stage's spend and where it came from: litellm_header (every call priced by
--                                          LiteLLM), estimated (another reporter), unknown (a call had no figure)
-- No prompt, input, output or answer text and no credential is stored. Rows are never changed (trigger below): a
-- prompt or skill change makes new rows and leaves the earlier revision's references as they were. A new table only:
-- nothing existing changes, and every reader works without it. Rollback: src/db/rollback/0121_stage_executions.down.sql
-- (drops the table; the timeline shows "no stage details recorded"; runs, steps, calls and costs are untouched).
CREATE TABLE IF NOT EXISTS "seo_stage_executions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "article_id" text,
  "revision_id" text,
  "calendar_id" text,
  "run_id" uuid NOT NULL,
  "correlation_id" text,
  "trace_id" text,
  "flow" text NOT NULL,
  "stage" text NOT NULL,
  "attempt" integer NOT NULL,
  "status" text NOT NULL,
  "error_type" text,
  "prompt_version" text,
  "prompt_sha256" text,
  "prompt_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "skill_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "models" text[] DEFAULT '{}'::text[] NOT NULL,
  "model_aliases" text[] DEFAULT '{}'::text[] NOT NULL,
  "config_sha256" text NOT NULL,
  "recipe_sha256" text,
  "input_tokens" integer DEFAULT 0 NOT NULL,
  "output_tokens" integer DEFAULT 0 NOT NULL,
  "cache_read_tokens" integer DEFAULT 0 NOT NULL,
  "cache_write_tokens" integer DEFAULT 0 NOT NULL,
  "total_tokens" integer DEFAULT 0 NOT NULL,
  "llm_calls" integer DEFAULT 0 NOT NULL,
  "cost_usd" double precision DEFAULT 0 NOT NULL,
  "cost_source" text DEFAULT 'unknown' NOT NULL,
  "started_at" timestamp with time zone NOT NULL,
  "finished_at" timestamp with time zone NOT NULL,
  "duration_ms" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "seo_stage_executions_run_stage_attempt" UNIQUE ("run_id", "stage", "attempt"),
  CONSTRAINT "seo_stage_executions_attempt_check" CHECK ("attempt" >= 1),
  CONSTRAINT "seo_stage_executions_status_check" CHECK ("status" IN ('succeeded', 'failed', 'cancelled')),
  CONSTRAINT "seo_stage_executions_cost_source_check" CHECK ("cost_source" IN ('litellm_header', 'estimated', 'unknown')),
  CONSTRAINT "seo_stage_executions_cost_check" CHECK ("cost_usd" >= 0),
  CONSTRAINT "seo_stage_executions_digests_check" CHECK ("config_sha256" ~ '^[0-9a-f]{64}$'
    AND ("prompt_sha256" IS NULL OR "prompt_sha256" ~ '^[0-9a-f]{64}$')
    AND ("recipe_sha256" IS NULL OR "recipe_sha256" ~ '^[0-9a-f]{64}$')
    AND ("trace_id" IS NULL OR "trace_id" ~ '^[0-9a-f]{32}$'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_stage_executions_run" ON "seo_stage_executions" ("run_id", "started_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_stage_executions_revision" ON "seo_stage_executions" ("revision_id", "started_at") WHERE "revision_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_stage_executions_article" ON "seo_stage_executions" ("article_id", "started_at") WHERE "article_id" IS NOT NULL;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "seo_stage_executions_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'stage executions are immutable: a retry or a changed prompt writes a new row (KAN-205)';
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "seo_stage_executions_immutable" ON "seo_stage_executions";--> statement-breakpoint
CREATE TRIGGER "seo_stage_executions_immutable" BEFORE UPDATE ON "seo_stage_executions"
  FOR EACH ROW EXECUTE FUNCTION "seo_stage_executions_immutable"();
