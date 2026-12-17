-- Rollback of 0124_lab_cloud_account.sql (KAN-208, D-413): drops the cloud sandbox accounts, the issued-session records
-- and the revocations. With no account no session can be issued (the broker refuses), which is the safe state. The
-- audit log keeps every lab.cloud.* entry. Sessions already issued expire on their own within the hour.
DROP TABLE IF EXISTS "lab_cloud_session";--> statement-breakpoint
DROP TABLE IF EXISTS "lab_cloud_revocation";--> statement-breakpoint
DROP TABLE IF EXISTS "lab_cloud_account";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0124_lab_cloud_account.sql';
