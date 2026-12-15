-- Phase 02 "Editorial workflow reliability" (docs/seo/decisions/D-340-editorial-workflow-reliability.md). Additive only:
-- three nullable or defaulted columns on seo_publications, three on seo_topic_candidates and one new table. Nothing is
-- rewritten except the backfill of after_publish_at on attempts that published before this (their after-publish work
-- ran then), so the reconciliation below never repeats it for them.
--
-- seo_publications.after_publish_*: what follows a calendar publication (the calendar item, the caches, search
--   engines, moks-rag, the announcement) is recorded as done; a run that died between the publish and that work, or a
--   retried publish that replayed its result, is reconciled by the editorial tick (publication.ts publicationSweep).
-- seo_topic_candidates.schedule_*: a valid topic that failed to schedule waits before it is tried again, so one topic
--   that fails every time no longer keeps every other valid topic off the calendar (topic-flows.ts).
-- dataforseo_budget_holds: the DataForSEO spend of a request in flight (or of a run that has not written its job row
--   yet), counted against the monthly budget under one advisory lock, so concurrent runs cannot all spend the same
--   remaining budget (dataforseo.ts DfsBudgetLedger).
-- Rollback: src/db/rollback/0099_workflow_reliability.down.sql (manual).
ALTER TABLE "seo_publications" ADD COLUMN IF NOT EXISTS "after_publish_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_publications" ADD COLUMN IF NOT EXISTS "after_publish_error" text;--> statement-breakpoint
ALTER TABLE "seo_publications" ADD COLUMN IF NOT EXISTS "after_publish_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "seo_publications" SET "after_publish_at" = coalesce("finished_at", "published_at", now())
  WHERE "status" = 'published' AND "after_publish_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_publications_after_publish_due" ON "seo_publications" ("published_at")
  WHERE "status" = 'published' AND "after_publish_at" IS NULL;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "schedule_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "schedule_retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_topic_candidates" ADD COLUMN IF NOT EXISTS "schedule_error" text;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "dataforseo_budget_holds" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "holder" text NOT NULL,
  "amount_usd" double precision DEFAULT 0 NOT NULL CHECK ("amount_usd" >= 0),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "dataforseo_budget_holds_expires" ON "dataforseo_budget_holds" ("expires_at");
