-- Phase 14 "SEO intelligence and continuous improvement" (docs/seo/decisions/D-351-seo-markets-and-outcomes.md).
-- No row is rewritten or removed; two unique keys are widened and two columns are added.
--
-- seo_keyword_metrics: the key was the query alone, so buying the same keyword for a second market (another
--   DataForSEO location or language) overwrote the first market's numbers. The key is now (query, location_code,
--   language_code): each market keeps its own metrics. Every existing row stays (one per query is also one per key).
-- seo_serp_ranks.device: desktop (every row before this) or mobile. The unique key now also names the language and
--   the device, so a mobile check no longer replaces the desktop one of the same day and market.
-- seo_topic_outcomes.d90: the first 90 days after publication, measured like d7, d28 and d56 (editorial/feedback.ts).
--
-- Rolling deploy: a keyword-metrics or rank job that a pod still on the old code starts while the new one migrates
-- fails on its ON CONFLICT clause and runs again at its next slot. Nothing is lost.
-- Rollback: src/db/rollback/0101_seo_markets_outcomes.down.sql (manual).
ALTER TABLE "seo_keyword_metrics" DROP CONSTRAINT IF EXISTS "seo_keyword_metrics_pkey";--> statement-breakpoint
ALTER TABLE "seo_keyword_metrics" ADD CONSTRAINT "seo_keyword_metrics_pkey" PRIMARY KEY ("query", "location_code", "language_code");--> statement-breakpoint
ALTER TABLE "seo_serp_ranks" ADD COLUMN IF NOT EXISTS "device" text DEFAULT 'desktop' NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_serp_ranks" DROP CONSTRAINT IF EXISTS "seo_serp_ranks_device_check";--> statement-breakpoint
ALTER TABLE "seo_serp_ranks" ADD CONSTRAINT "seo_serp_ranks_device_check" CHECK ("device" IN ('desktop', 'mobile'));--> statement-breakpoint
ALTER TABLE "seo_serp_ranks" DROP CONSTRAINT IF EXISTS "seo_serp_ranks_query_day_location_key";--> statement-breakpoint
ALTER TABLE "seo_serp_ranks" DROP CONSTRAINT IF EXISTS "seo_serp_ranks_query_day_market_device_key";--> statement-breakpoint
ALTER TABLE "seo_serp_ranks" ADD CONSTRAINT "seo_serp_ranks_query_day_market_device_key" UNIQUE ("query", "checked_on", "location_code", "language_code", "device");--> statement-breakpoint
ALTER TABLE "seo_topic_outcomes" ADD COLUMN IF NOT EXISTS "d90" jsonb;
