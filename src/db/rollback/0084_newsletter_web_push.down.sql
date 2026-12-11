-- Rollback of 0084_newsletter_web_push.sql (manual). Drops the browser subscriptions (readers would have to allow
-- notifications again) and the announcement record. Nothing in Mailchimp is touched.
DROP TABLE IF EXISTS "post_announcement";--> statement-breakpoint
DROP TABLE IF EXISTS "push_subscription";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0084_newsletter_web_push.sql';
