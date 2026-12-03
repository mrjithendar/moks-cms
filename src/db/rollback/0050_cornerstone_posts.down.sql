-- Manual rollback of 0050_cornerstone_posts.sql (never applied automatically). Every post loses its cornerstone flag.
-- Pending "cornerstone stale" recommendations stay listed until reviewed; remove them first if wanted:
--   DELETE FROM seo_recommendations WHERE category = 'cornerstone_stale' AND review_status = 'pending';
ALTER TABLE "post" DROP COLUMN IF EXISTS "cornerstone";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0050_cornerstone_posts.sql';
