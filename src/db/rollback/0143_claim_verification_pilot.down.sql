-- Rollback of 0143_claim_verification_pilot.sql (KAN-238, manual). Run only after deploying code from before it: that
-- code never reads these tables. Dropping them loses the pilot's opt-ins (so no draft is held by the pilot any more)
-- and every claim verification result; no draft, post or calendar item is touched.
DROP TABLE IF EXISTS "seo_claim_verifications";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_claim_pilot_drafts";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0143_claim_verification_pilot.sql';
