-- Rollback of 0101_seo_markets_outcomes.sql (manual). Run only after deploying code from before it.
-- The old keys allow one keyword-metrics row per query and one rank row per query, day and location, so the extra
-- rows are removed first: for each query the newest metrics of the market in Settings → Integrations → DataForSEO are
-- kept (the default market, 2840/en, when none is saved), every mobile rank row is removed, and the 90-day outcome
-- windows are dropped (they are measured again if the migration is applied again).
DELETE FROM "seo_keyword_metrics" m USING (
  SELECT "query", "location_code", "language_code", row_number() OVER (
    PARTITION BY "query" ORDER BY ("location_code" = coalesce((SELECT ("value"->'dataforseo'->>'locationCode')::int FROM "setting" WHERE "key" = 'seo'), 2840)
      AND "language_code" = coalesce((SELECT "value"->'dataforseo'->>'languageCode' FROM "setting" WHERE "key" = 'seo'), 'en')) DESC, "fetched_at" DESC) AS rn
  FROM "seo_keyword_metrics") d
WHERE d.rn > 1 AND m."query" = d."query" AND m."location_code" = d."location_code" AND m."language_code" = d."language_code";--> statement-breakpoint
ALTER TABLE "seo_keyword_metrics" DROP CONSTRAINT IF EXISTS "seo_keyword_metrics_pkey";--> statement-breakpoint
ALTER TABLE "seo_keyword_metrics" ADD CONSTRAINT "seo_keyword_metrics_pkey" PRIMARY KEY ("query");--> statement-breakpoint
DELETE FROM "seo_serp_ranks" WHERE "device" <> 'desktop';--> statement-breakpoint
DELETE FROM "seo_serp_ranks" r USING (
  SELECT "id", row_number() OVER (PARTITION BY "query", "checked_on", "location_code" ORDER BY "checked_at" DESC) AS rn FROM "seo_serp_ranks") d
WHERE d.rn > 1 AND r."id" = d."id";--> statement-breakpoint
ALTER TABLE "seo_serp_ranks" DROP CONSTRAINT IF EXISTS "seo_serp_ranks_query_day_market_device_key";--> statement-breakpoint
ALTER TABLE "seo_serp_ranks" ADD CONSTRAINT "seo_serp_ranks_query_day_location_key" UNIQUE ("query", "checked_on", "location_code");--> statement-breakpoint
ALTER TABLE "seo_serp_ranks" DROP CONSTRAINT IF EXISTS "seo_serp_ranks_device_check";--> statement-breakpoint
ALTER TABLE "seo_serp_ranks" DROP COLUMN IF EXISTS "device";--> statement-breakpoint
ALTER TABLE "seo_topic_outcomes" DROP COLUMN IF EXISTS "d90";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0101_seo_markets_outcomes.sql';
