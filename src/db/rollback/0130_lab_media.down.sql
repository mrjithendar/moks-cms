-- Rollback of 0130_lab_media.sql (KAN-215, D-420). The first rollback is in the application: switch media generation
-- off (LAB_MEDIA=off, or drop the affected kind from LAB_MEDIA_KINDS), quarantine unsafe assets and regenerate from the
-- preserved source data after review. Assets are evidence, so this file refuses while any exist.
DO $do$
BEGIN
  IF to_regclass('public.lab_media_asset') IS NOT NULL AND EXISTS (SELECT 1 FROM "lab_media_asset") THEN
    RAISE EXCEPTION 'lab_media_asset holds experiment media: quarantine or export it before dropping the table (D-420)';
  END IF;
END;
$do$;--> statement-breakpoint
DROP TABLE IF EXISTS "lab_media_asset";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0130_lab_media.sql';
