-- KAN-221 / D-426 (docs/seo/decisions/D-426-indexing-protection.md): approval-gated search engine submissions, their
-- receipts, and the indexing state that only Search Console or Bing URL inspection may set. Additive only: three new
-- tables, nothing existing changes. seo_indexing_submission is the queue: one row per URL, provider and content
-- revision (a partial unique index deduplicates them); a row can be sent only once an admin approved it (CHECK below).
-- seo_indexing_receipt records every provider answer (a receipt, never proof of indexing) and has no foreign key, so
-- receipts outlive the queue. seo_indexing_status holds the indexing state observed by Search Console or Bing URL
-- inspection; a CHECK keeps any other source (a submission, IndexNow) out. Crawl history stays in
-- seo_technical_scans / seo_technical_issues (unchanged). Rollback: src/db/rollback/0135_seo_indexing_protection.down.sql
-- (drops the queue and the indexing state; keeps the receipts, as the ticket asks).
CREATE TABLE IF NOT EXISTS "seo_indexing_submission" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "url" text NOT NULL,
  "path" text NOT NULL,
  "provider" text NOT NULL,
  "revision" text NOT NULL,
  "article_id" uuid REFERENCES "post"("id") ON DELETE SET NULL,
  "reason" text NOT NULL,
  "status" text DEFAULT 'pending_approval' NOT NULL,
  "requested_by" text NOT NULL,
  "requested_at" timestamp with time zone DEFAULT now() NOT NULL,
  "approved_by" text,
  "approved_at" timestamp with time zone,
  "cancelled_by" text,
  "cancelled_reason" text,
  "cancelled_at" timestamp with time zone,
  "attempts" integer DEFAULT 0 NOT NULL,
  "next_attempt_at" timestamp with time zone,
  "last_http_status" integer,
  "last_error" text,
  "submitted_at" timestamp with time zone,
  CONSTRAINT "seo_indexing_submission_provider_check" CHECK ("provider" IN ('indexnow', 'bing')),
  CONSTRAINT "seo_indexing_submission_status_check" CHECK ("status" IN ('pending_approval', 'approved', 'sending', 'retry', 'submitted', 'rejected', 'failed', 'cancelled')),
  CONSTRAINT "seo_indexing_submission_url_check" CHECK ("url" ~ '^https://' AND "path" ~ '^/'),
  CONSTRAINT "seo_indexing_submission_approved" CHECK ("status" IN ('pending_approval', 'cancelled') OR ("approved_by" IS NOT NULL AND "approved_at" IS NOT NULL)),
  CONSTRAINT "seo_indexing_submission_cancelled" CHECK ("status" <> 'cancelled' OR "cancelled_at" IS NOT NULL)
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_indexing_submission_dedupe" ON "seo_indexing_submission" ("provider", "url", "revision") WHERE "status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_indexing_submission_due" ON "seo_indexing_submission" ("provider", "status", "next_attempt_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_indexing_receipt" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "submission_id" uuid NOT NULL,
  "provider" text NOT NULL,
  "url" text NOT NULL,
  "http_status" integer,
  "outcome" text NOT NULL,
  "detail" text,
  "received_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "seo_indexing_receipt_outcome_check" CHECK ("outcome" IN ('accepted', 'rejected', 'throttled', 'error'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_indexing_receipt_provider" ON "seo_indexing_receipt" ("provider", "received_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_indexing_receipt_submission" ON "seo_indexing_receipt" ("submission_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_indexing_status" (
  "url" text NOT NULL,
  "source" text NOT NULL,
  "state" text NOT NULL,
  "detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "checked_at" timestamp with time zone NOT NULL,
  CONSTRAINT "seo_indexing_status_pk" PRIMARY KEY ("url", "source"),
  CONSTRAINT "seo_indexing_status_source_check" CHECK ("source" IN ('search_console', 'bing_url_inspection')),
  CONSTRAINT "seo_indexing_status_state_check" CHECK ("state" IN ('indexed', 'not_indexed', 'unknown'))
);
