-- Rollback of 0098_system_fonts.sql (manual): published and draft fonts go back to those of the revision before the
-- migration's own (Appearance → History lists both; restoring that revision there does the same for the whole
-- appearance). A new revision records the change. Nothing happens if the migration changed nothing.
WITH "before" AS (
  SELECT r."payload" #> '{config,theme,fonts}' AS "fonts"
  FROM "revision" AS r
  WHERE r."entity" = 'site-config' AND r."entity_id" = 'site'
    AND r."version" < (SELECT m."version" FROM "revision" AS m WHERE m."entity" = 'site-config' AND m."entity_id" = 'site' AND m."reason" LIKE '%(migration 0098)' ORDER BY m."version" DESC LIMIT 1)
  ORDER BY r."version" DESC LIMIT 1
)
UPDATE "site_config" SET "config" = jsonb_set("config", '{theme,fonts}', (SELECT "fonts" FROM "before"), true), "version" = "version" + 1, "updated_at" = now()
WHERE "key" = 'draft' AND (SELECT "fonts" FROM "before") IS NOT NULL;--> statement-breakpoint
WITH "before" AS (
  SELECT r."payload" #> '{config,theme,fonts}' AS "fonts"
  FROM "revision" AS r
  WHERE r."entity" = 'site-config' AND r."entity_id" = 'site'
    AND r."version" < (SELECT m."version" FROM "revision" AS m WHERE m."entity" = 'site-config' AND m."entity_id" = 'site' AND m."reason" LIKE '%(migration 0098)' ORDER BY m."version" DESC LIMIT 1)
  ORDER BY r."version" DESC LIMIT 1
), "pub" AS (
  UPDATE "site_config" SET "config" = jsonb_set("config", '{theme,fonts}', (SELECT "fonts" FROM "before"), true), "version" = "version" + 1, "base_version" = "version" + 1, "updated_at" = now(), "updated_by" = NULL
  WHERE "key" = 'published' AND (SELECT "fonts" FROM "before") IS NOT NULL
  RETURNING "version", "schema_version", "config"
)
INSERT INTO "revision" ("entity", "entity_id", "version", "reason", "payload", "author_id")
SELECT 'site-config', 'site', "version", 'rollback of migration 0098 (fonts as before)', jsonb_build_object('schemaVersion', "schema_version", 'config', "config"), NULL FROM "pub";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0098_system_fonts.sql';
