-- Rollback of 0136_seo_attention.sql (KAN-222, D-427): drops the attention scans and issues. The suggestions the scan
-- made stay in seo_recommendations with every review decision and outcome on them; the Calendar is not touched. With the
-- tables gone the scan has nowhere to write, so pause it first (Recommendations → Pages that need attention → Pause new
-- suggestions, or SEO_ATTENTION_PAUSED=on).
DROP TABLE IF EXISTS "seo_attention_issue";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_attention_scan";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0136_seo_attention.sql';
