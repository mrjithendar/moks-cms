-- D-128 (docs/seo/DECISIONS.md): sticky (pinned) posts. pinned_at is when an admin pinned the post (null = not
-- pinned); pinned posts are listed first on the homepage and on their collection and category listings, most recently
-- pinned first. pinned_until is an optional end: once it has passed (compared in UTC when a page renders) the post is
-- listed by date again, with no job to clear it. Feeds, sitemaps and llms.txt keep date order.
-- Additive: two nullable columns without a default, so the post table is not rewritten.
-- Rollback: src/db/rollback/0062_sticky_posts.down.sql (manual).
ALTER TABLE "post" ADD COLUMN IF NOT EXISTS "pinned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post" ADD COLUMN IF NOT EXISTS "pinned_until" timestamp with time zone;
