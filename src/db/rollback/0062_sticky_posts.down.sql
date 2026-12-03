-- Manual rollback of 0062_sticky_posts.sql (never applied automatically). Every post loses its pin and listings go back
-- to date order. Roll the app back first: the code reads both columns.
ALTER TABLE "post" DROP COLUMN IF EXISTS "pinned_at", DROP COLUMN IF EXISTS "pinned_until";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0062_sticky_posts.sql';
