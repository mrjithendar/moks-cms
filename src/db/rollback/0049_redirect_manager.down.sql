-- Manual rollback of 0049_redirect_manager.sql (never applied automatically). The 410 Gone rows are deleted first:
-- without the `gone` column they would be redirects to an empty path. Redirects keep working; their hit counts go.
DELETE FROM "redirect" WHERE "gone";--> statement-breakpoint
ALTER TABLE "redirect" DROP COLUMN IF EXISTS "gone", DROP COLUMN IF EXISTS "hits", DROP COLUMN IF EXISTS "last_hit_at", DROP COLUMN IF EXISTS "updated_at", DROP COLUMN IF EXISTS "created_by";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0049_redirect_manager.sql';
