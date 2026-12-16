-- Rollback of 0120_lab_signed_evidence.sql (KAN-195, D-408): drops the countersigned Lab evidence. Verification records
-- keep their v1/v2 attestations, so pages fall back to "full" or "partial" attestation; nothing shows a signed level.
DROP TABLE IF EXISTS "lab_signed_evidence";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0120_lab_signed_evidence.sql';
