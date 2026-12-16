-- Manual rollback of 0116_audit_target_index.sql (KAN-180, D-392): drops the index it added. Nothing else changes; the
-- timeline keeps working, only slower on a large audit log.
DROP INDEX IF EXISTS "audit_target_created_idx";
