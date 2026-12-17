-- Rollback of 0131_lab_publication.sql (KAN-216, D-421). The first rollback is in the application: pause the Git
-- integration (LAB_PUBLISH=off). Bundles are the record of what was (or will be) published, so this file refuses while
-- any exist; commits already in the experiment code repository are never touched by a rollback.
DO $do$
BEGIN
  IF to_regclass('public.lab_publication') IS NOT NULL AND EXISTS (SELECT 1 FROM "lab_publication") THEN
    RAISE EXCEPTION 'lab_publication holds experiment publications: export them before dropping the table (D-421)';
  END IF;
END;
$do$;--> statement-breakpoint
DROP TABLE IF EXISTS "lab_publication";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0131_lab_publication.sql';
