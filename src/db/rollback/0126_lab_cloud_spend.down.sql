-- Rollback of 0126_lab_cloud_spend.sql (KAN-210, D-415). Refuses while the inventory still lists Lab resources that
-- are not cleaned up (active, quarantined, unknown or delete_failed): dropping it would lose track of what may still
-- cost money. Clean them up (or confirm them gone in the account) first. Drops budgets, reservations, charges, the
-- inventory and the quarantine columns; with no budget nothing can be reserved, so nothing new is provisioned.
-- Keeps lab_cloud_audit and its trigger on purpose: the audit trail outlives the feature (drop it by hand only after
-- exporting it, per D-415). Re-applying 0126 reuses it.
DO $do$
BEGIN
  IF to_regclass('public.lab_cloud_resource') IS NOT NULL
    AND EXISTS (SELECT 1 FROM "lab_cloud_resource" WHERE "state" IN ('active', 'quarantined', 'unknown', 'delete_failed')) THEN
    RAISE EXCEPTION 'lab_cloud_resource still lists Lab resources that are not cleaned up: run the reconciler or resolve them first (D-415)';
  END IF;
END;
$do$;--> statement-breakpoint
DROP TABLE IF EXISTS "lab_cloud_resource";--> statement-breakpoint
DROP TABLE IF EXISTS "lab_cloud_charge";--> statement-breakpoint
DROP TABLE IF EXISTS "lab_cloud_reservation";--> statement-breakpoint
DROP TABLE IF EXISTS "lab_cloud_budget";--> statement-breakpoint
ALTER TABLE "lab_cloud_account" DROP COLUMN IF EXISTS "quarantine_reason";--> statement-breakpoint
ALTER TABLE "lab_cloud_account" DROP COLUMN IF EXISTS "quarantined_at";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0126_lab_cloud_spend.sql';
