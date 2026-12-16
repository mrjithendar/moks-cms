-- Manual rollback of 0106_serp_owned_features.sql. Only the column is dropped: which SERP features linked to the site
-- is lost; item_types (which features showed) stays. Run after the code that writes the column is rolled back.
ALTER TABLE "seo_serp_ranks" DROP COLUMN IF EXISTS "owned_features";
--> statement-breakpoint
DELETE FROM schema_migrations WHERE name = '0106_serp_owned_features.sql';
