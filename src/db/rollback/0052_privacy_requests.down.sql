-- Manual rollback of 0052_privacy_requests.sql (never applied automatically).
-- comment.user_id stays nullable: making it NOT NULL again would mean deleting the comments of erased accounts (and
-- every reply to them). Code from before 0052 joins comments to their account, so it simply does not show those.
-- Export the privacy_request table first if the record of past exports and erasures is still needed.
DROP TABLE IF EXISTS "privacy_request";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0052_privacy_requests.sql';
