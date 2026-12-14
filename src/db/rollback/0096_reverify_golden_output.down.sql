-- Rollback of 0096_reverify_golden_output.sql (manual): accepted outputs and drift counts go; the commands are compared
-- with their latest good lab recording only until the columns come back. Live posts are untouched.
DROP INDEX IF EXISTS "seo_post_reverify_drift_idx";--> statement-breakpoint
ALTER TABLE "seo_post_reverify" DROP COLUMN IF EXISTS "drift";--> statement-breakpoint
ALTER TABLE "seo_post_reverify" DROP COLUMN IF EXISTS "golden";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0096_reverify_golden_output.sql';
