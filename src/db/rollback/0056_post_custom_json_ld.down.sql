-- Manual rollback of 0056_post_custom_json_ld.sql (never applied automatically). Every post loses its custom JSON-LD
-- (the text typed in Search appearance → Custom structured data); revisions keep a copy in their payload.
ALTER TABLE "post" DROP COLUMN IF EXISTS "custom_json_ld";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0056_post_custom_json_ld.sql';
