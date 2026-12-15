-- D-324 (docs/APPEARANCE.md "System fonts"): the site switches to the fonts that download nothing, on the owner's ask
-- (2026-12-15, "implement lighter fonts from your end"): body and headings "system", code "system-mono" (added in #550).
-- Published and draft settings both change (only where the fonts differ), so publishing an older draft later doesn't
-- bring the web fonts back. The published change is a new revision ("migration 0098"), so Appearance → History lists
-- it and can restore the fonts from before. Everything else in the settings is untouched. Nothing happens on a site
-- that has never published its appearance (it keeps the defaults). The server that applies this clears the page
-- caches and purges Cloudflare (src/instrumentation.ts), as a publish does.
-- Rollback: src/db/rollback/0098_system_fonts.down.sql (manual).
UPDATE "site_config" AS d SET
  "config" = jsonb_set(jsonb_set(d."config", '{theme}', COALESCE(d."config" -> 'theme', '{}'::jsonb), true), '{theme,fonts}', '{"body":"system","heading":"system","code":"system-mono"}'::jsonb, true),
  "version" = d."version" + 1,
  "base_version" = CASE
    WHEN d."base_version" = (SELECT p."version" FROM "site_config" AS p WHERE p."key" = 'published' AND (p."config" #> '{theme,fonts}') IS DISTINCT FROM '{"body":"system","heading":"system","code":"system-mono"}'::jsonb)
    THEN d."base_version" + 1 ELSE d."base_version" END,
  "updated_at" = now()
WHERE d."key" = 'draft' AND (d."config" #> '{theme,fonts}') IS DISTINCT FROM '{"body":"system","heading":"system","code":"system-mono"}'::jsonb;--> statement-breakpoint
WITH "pub" AS (
  UPDATE "site_config" SET
    "config" = jsonb_set(jsonb_set("config", '{theme}', COALESCE("config" -> 'theme', '{}'::jsonb), true), '{theme,fonts}', '{"body":"system","heading":"system","code":"system-mono"}'::jsonb, true),
    "version" = "version" + 1,
    "base_version" = "version" + 1,
    "updated_at" = now(),
    "updated_by" = NULL
  WHERE "key" = 'published' AND ("config" #> '{theme,fonts}') IS DISTINCT FROM '{"body":"system","heading":"system","code":"system-mono"}'::jsonb
  RETURNING "version", "schema_version", "config"
)
INSERT INTO "revision" ("entity", "entity_id", "version", "reason", "payload", "author_id")
SELECT 'site-config', 'site', "version", 'lighter fonts: system fonts for body, headings and code (migration 0098)', jsonb_build_object('schemaVersion', "schema_version", 'config', "config"), NULL FROM "pub";
