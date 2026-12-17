-- Rollback of 0125_lab_infra_approval.sql (KAN-209, D-414): drops the plan approvals. With no approval the apply gate
-- blocks every apply (provisioning frozen); cleanup of Lab-owned resources does not depend on approvals and keeps
-- working. The audit log keeps every lab.cloud.plan.* entry.
DROP TABLE IF EXISTS "lab_infra_approval";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0125_lab_infra_approval.sql';
