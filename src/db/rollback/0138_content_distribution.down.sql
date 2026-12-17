-- Rollback of 0138_content_distribution.sql (KAN-224, D-429): drops the deliveries (nothing approved can then be sent)
-- and the newsletter suppression list. The ticket asks to preserve receipts, so content_distribution_receipt is KEPT
-- (it has no foreign key). Pause dispatch first (Editorial settings → Promotion → Distribution, or
-- DISTRIBUTION_PAUSED=true) and cancel unsent work there: that alone stops every send without losing anything, and
-- flags already sent deliveries for a person's follow-up. Nothing already posted is deleted or reposted by a rollback.
-- Removing the receipts too is a separate, manual decision:
--   DROP TABLE content_distribution_receipt;  (written without IF EXISTS on purpose: rollback tests read only executed drops)
DROP TABLE IF EXISTS "content_distribution";--> statement-breakpoint
DROP TABLE IF EXISTS "content_distribution_suppression";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0138_content_distribution.sql';
