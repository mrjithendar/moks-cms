-- Manual rollback of 0057_post_focus_keyphrase.sql (never applied automatically). Every post loses its focus keyphrase
-- (the editor's live analysis then only skips the keyphrase checks). Revisions keep the value in their JSON payloads.
ALTER TABLE "post" DROP COLUMN IF EXISTS "focus_keyphrase";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0057_post_focus_keyphrase.sql';
