-- Manual rollback of 0109_discovery_owner_choices.sql (D-372). Restores, from the gate row the migration wrote to
-- audit_log, the topic discovery settings, the X topic spikes topics and the content sources' on/off state as they
-- were before it. A change made by hand since the migration to those same values is lost (the whole topic discovery
-- settings value comes back), so look at Editorial → Settings → Discovery first. Feeds the migration added are
-- marked deleted; feeds that were there before get back their own on/off state. Nothing happens if the migration
-- changed nothing (no gate row).
UPDATE "setting" AS s SET "value" = a."detail" -> 'discovery', "updated_at" = now(), "updated_by" = NULL
FROM "audit_log" AS a
WHERE a."action" = 'migration.0109.discovery_owner_choices' AND s."key" = 'editorial_discovery' AND a."detail" ? 'discovery';--> statement-breakpoint
UPDATE "setting" AS s SET "value" = jsonb_set(s."value", '{x,topics}', a."detail" -> 'seo_x_topics'), "updated_at" = now(), "updated_by" = NULL
FROM "audit_log" AS a
WHERE a."action" = 'migration.0109.discovery_owner_choices' AND s."key" = 'seo'
  AND jsonb_typeof(a."detail" -> 'seo_x_topics') = 'array' AND jsonb_typeof(s."value" -> 'x') = 'object';--> statement-breakpoint
UPDATE "news_sources" SET "deleted_at" = now(), "enabled" = false, "updated_at" = now()
WHERE "created_by" = 'migration 0109' AND "deleted_at" IS NULL;--> statement-breakpoint
UPDATE "news_sources" AS n SET "enabled" = (e.v ->> 'enabled')::boolean, "updated_at" = now()
FROM "audit_log" AS a, jsonb_array_elements(a."detail" -> 'sources') AS e(v)
WHERE a."action" = 'migration.0109.discovery_owner_choices' AND n."deleted_at" IS NULL AND n."url" = e.v ->> 'url';--> statement-breakpoint
DELETE FROM "audit_log" WHERE "action" = 'migration.0109.discovery_owner_choices';--> statement-breakpoint
DELETE FROM schema_migrations WHERE name = '0109_discovery_owner_choices.sql';
