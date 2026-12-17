-- KAN-214 / D-419 (docs/seo/decisions/D-419-lab-benchmark-statistics.md): the Python vs Go Lambda benchmark.
-- lab_benchmark_raw keeps the raw request records of one experiment run exactly as the harness wrote them, with the
-- matrix and build they were measured under; it is append-only (no update, no delete), so every summary can be
-- recomputed. lab_benchmark_summary holds the analyses of a raw set, one current summary per analysis version; a
-- wrong summary is invalidated (kept, with the reason) and regenerated from the raw records, never edited.
-- Rollback: invalidate affected summaries and regenerate with the last validated analysis version (D-419). The down
-- migration refuses while raw results exist, so measured data is never dropped by a rollback.
CREATE TABLE IF NOT EXISTS "lab_benchmark_raw" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "run_id" uuid NOT NULL REFERENCES "lab_experiment_run"("id") ON DELETE RESTRICT,
  "experiment_id" text NOT NULL REFERENCES "lab_experiment"("experiment_id") ON DELETE RESTRICT,
  "raw_digest" text NOT NULL,
  "record_count" integer NOT NULL,
  "matrix" jsonb NOT NULL,
  "build" jsonb NOT NULL,
  "records" jsonb NOT NULL,
  "recorded_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_benchmark_raw_digest" CHECK ("raw_digest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "lab_benchmark_raw_count" CHECK ("record_count" >= 0 AND jsonb_typeof("records") = 'array' AND jsonb_array_length("records") = "record_count"),
  CONSTRAINT "lab_benchmark_raw_once" UNIQUE ("run_id", "raw_digest")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_benchmark_raw_experiment" ON "lab_benchmark_raw" ("experiment_id", "created_at");--> statement-breakpoint
CREATE OR REPLACE FUNCTION "lab_benchmark_raw_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'lab_benchmark_raw is append-only: % is not allowed (D-419)', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$fn$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "lab_benchmark_raw_no_change" ON "lab_benchmark_raw";--> statement-breakpoint
CREATE TRIGGER "lab_benchmark_raw_no_change" BEFORE UPDATE OR DELETE ON "lab_benchmark_raw" FOR EACH ROW EXECUTE FUNCTION "lab_benchmark_raw_immutable"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "lab_benchmark_raw_no_truncate" ON "lab_benchmark_raw";--> statement-breakpoint
CREATE TRIGGER "lab_benchmark_raw_no_truncate" BEFORE TRUNCATE ON "lab_benchmark_raw" FOR EACH STATEMENT EXECUTE FUNCTION "lab_benchmark_raw_immutable"();--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_benchmark_summary" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "raw_id" uuid NOT NULL REFERENCES "lab_benchmark_raw"("id") ON DELETE RESTRICT,
  "experiment_id" text NOT NULL,
  "analysis_version" text NOT NULL,
  "status" text NOT NULL,
  "summary" jsonb NOT NULL,
  "pricing" jsonb,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "invalidated_at" timestamp with time zone,
  "invalidated_reason" text,
  CONSTRAINT "lab_benchmark_summary_status" CHECK ("status" IN ('valid', 'rejected', 'invalidated')),
  CONSTRAINT "lab_benchmark_summary_invalidated" CHECK (("status" = 'invalidated') = ("invalidated_at" IS NOT NULL AND "invalidated_reason" IS NOT NULL))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_benchmark_summary_current" ON "lab_benchmark_summary" ("raw_id", "analysis_version") WHERE "status" <> 'invalidated';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_benchmark_summary_experiment" ON "lab_benchmark_summary" ("experiment_id", "created_at");
