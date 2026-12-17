-- Rollback of 0128_lab_experiment_run.sql (KAN-213, D-418). The first rollback is switching provisioning off
-- (LAB_CLOUD_PROVISIONING=off or the kill switch): no new apply starts, cleanup keeps running, and remote state, locks
-- and resource ownership records stay. This file removes the run records and refuses while any run is not verified
-- clean (phase other than completed), so nothing that may still exist in a sandbox account loses its record. The
-- resources (lab_cloud_resource), the audit log and the remote state in the sandbox bucket are not touched.
DO $do$
BEGIN
  IF to_regclass('public.lab_experiment_run') IS NOT NULL
    AND EXISTS (SELECT 1 FROM "lab_experiment_run" WHERE "phase" <> 'completed') THEN
    RAISE EXCEPTION 'lab_experiment_run has runs that are not verified clean: finish their cleanup first (D-418)';
  END IF;
END;
$do$;--> statement-breakpoint
DROP TABLE IF EXISTS "lab_experiment_run";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0128_lab_experiment_run.sql';
