-- Rollback of 0139_lab_brand.sql (KAN-195, D-430). The first rollback is in the application: turn watermarking off in
-- the Lab settings (public exports pause, masters stay private) or re-activate an earlier branding version. Derivatives
-- are published evidence, so this file refuses while any exist; settings alone may be dropped.
DO $do$
BEGIN
  IF to_regclass('public.lab_media_derivative') IS NOT NULL AND EXISTS (SELECT 1 FROM "lab_media_derivative") THEN
    RAISE EXCEPTION 'lab_media_derivative holds branded Lab media: retire and export it before dropping the table (D-430)';
  END IF;
END;
$do$;--> statement-breakpoint
DROP TABLE IF EXISTS "lab_media_derivative";--> statement-breakpoint
DROP TABLE IF EXISTS "lab_brand_settings";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0139_lab_brand.sql';
