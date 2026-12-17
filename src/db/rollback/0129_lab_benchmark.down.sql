-- Rollback of 0129_lab_benchmark.sql (KAN-214, D-419). The first rollback is in the application: invalidate the
-- affected summaries and regenerate them from the raw records with the last validated analysis version. Raw results
-- are immutable, so this file refuses while any exist: export them first (GET /api/admin/lab/experiments/:id/benchmark/raw/:rawId)
-- and keep the export with the run's evidence.
DO $do$
BEGIN
  IF to_regclass('public.lab_benchmark_raw') IS NOT NULL AND EXISTS (SELECT 1 FROM "lab_benchmark_raw") THEN
    RAISE EXCEPTION 'lab_benchmark_raw holds raw benchmark results: export them before dropping the tables (D-419)';
  END IF;
END;
$do$;--> statement-breakpoint
DROP TABLE IF EXISTS "lab_benchmark_summary";--> statement-breakpoint
DROP TABLE IF EXISTS "lab_benchmark_raw";--> statement-breakpoint
DROP FUNCTION IF EXISTS "lab_benchmark_raw_immutable"();--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0129_lab_benchmark.sql';
