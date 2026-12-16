-- Rollback of 0101_quality_claims.sql (manual). Run only after deploying code from before it: that code never reads
-- these tables. Dropping them loses the claim records of quality runs and people's accept/reject decisions on claims;
-- no post, run, check or calendar item is touched.
DROP TABLE IF EXISTS "seo_quality_claim_reviews";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_quality_claims";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0101_quality_claims.sql';
