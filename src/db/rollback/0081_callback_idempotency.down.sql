-- Rollback of 0081_callback_idempotency.sql (manual). Callbacks then simply run again when an attempt repeats them.
DROP INDEX IF EXISTS "seo_callback_requests_run_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_callback_requests_started_idx";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_callback_requests";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0081_callback_idempotency.sql';
