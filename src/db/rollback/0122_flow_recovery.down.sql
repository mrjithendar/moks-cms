-- Rollback of 0122_flow_recovery.sql (KAN-206, D-411): set FLOW_RECOVERY=false in the agent first (its stage ledger calls
-- the web app for this table). Drops the stage checkpoints and the evidence invalidation marks; Lab evidence that was
-- marked invalidated counts again as it did before. Runs, research checkpoints (0114) and the audit log are unchanged.
DROP TABLE IF EXISTS "seo_flow_stage_checkpoints";--> statement-breakpoint
ALTER TABLE "lab_signed_evidence" DROP COLUMN IF EXISTS "invalidated_reason";--> statement-breakpoint
ALTER TABLE "lab_signed_evidence" DROP COLUMN IF EXISTS "invalidated_at";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0122_flow_recovery.sql';
