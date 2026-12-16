-- Rollback of 0103_content_maintenance.sql (manual): the inventory, maintenance statuses and their audit records go.
-- Live posts, their re-verification (seo_post_reverify) and any optimisation draft a correction became are untouched.
DROP TABLE IF EXISTS "seo_post_maintenance_events";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_post_maintenance";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_content_dependencies";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0103_content_maintenance.sql';
