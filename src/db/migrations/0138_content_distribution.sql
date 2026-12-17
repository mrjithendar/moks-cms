-- KAN-224 / D-429 (docs/seo/decisions/D-429-content-distribution-and-attribution.md): distribution of an approved,
-- published article to LinkedIn, X, the newsletter, RSS and GitHub cross-links, one delivery per channel, audience
-- and account, each bound by an admin's approval to a digest of its exact content, audience, account and schedule.
-- Additive only: three new tables, nothing existing changes, no foreign keys (receipts outlive deliveries and posts).
-- content_distribution: the deliveries (preview → approval → dispatch). A CHECK refuses any sendable state without an
--   approver and with an approved digest other than the current one, so an edit (new digest) can never be sent on an
--   old approval. A partial unique index allows one live delivery per post, channel, audience and account (no
--   duplicate delivery, no reposting); the idempotency key is unique too.
-- content_distribution_receipt: every attempt and provider answer (counts and provider ids only: no recipient address,
--   no credential). Kept on rollback.
-- content_distribution_suppression: recipients excluded from the newsletter channel, by Mailchimp's member hash (MD5 of
--   the lower-case address): no address is stored.
-- Settings (pause) are the `setting` row "content_distribution".
-- Rollback: src/db/rollback/0138_content_distribution.down.sql (drops deliveries and suppressions, keeps receipts).
CREATE TABLE IF NOT EXISTS "content_distribution" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "post_id" uuid NOT NULL,
  "post_version" integer NOT NULL,
  "source_hash" text NOT NULL,
  "channel" text NOT NULL CHECK ("channel" IN ('linkedin', 'x', 'newsletter', 'rss', 'github')),
  "audience" text NOT NULL,
  "account" text NOT NULL,
  "schedule_at" timestamp with time zone NOT NULL,
  "title" text,
  "body" text NOT NULL,
  "link" text NOT NULL,
  "media" jsonb,
  "campaign" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "digest" text NOT NULL,
  "status" text DEFAULT 'draft' NOT NULL CHECK ("status" IN ('draft', 'approved', 'sending', 'retry', 'ambiguous', 'parked', 'sent', 'stale', 'failed', 'cancelled')),
  "approved_by" text,
  "approved_by_label" text,
  "approved_at" timestamp with time zone,
  "approved_digest" text,
  "idempotency_key" text,
  "attempts" integer DEFAULT 0 NOT NULL,
  "next_attempt_at" timestamp with time zone,
  "last_error" text,
  "provider_ref" text,
  "provider_url" text,
  "sent_at" timestamp with time zone,
  "status_reason" text,
  "follow_up_required" boolean DEFAULT false NOT NULL,
  "follow_up_note" text,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "content_distribution_approved" CHECK ("status" NOT IN ('approved', 'sending', 'retry', 'ambiguous', 'parked', 'sent') OR ("approved_by" IS NOT NULL AND "approved_at" IS NOT NULL AND "approved_digest" IS NOT NULL AND "idempotency_key" IS NOT NULL)),
  CONSTRAINT "content_distribution_digest_bound" CHECK ("status" NOT IN ('approved', 'sending', 'retry') OR "approved_digest" = "digest")
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "content_distribution_one_live" ON "content_distribution" ("post_id", "channel", "audience", "account") WHERE "status" NOT IN ('stale', 'failed', 'cancelled');--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "content_distribution_idempotency" ON "content_distribution" ("idempotency_key") WHERE "idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "content_distribution_due" ON "content_distribution" ("status", "schedule_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "content_distribution_post" ON "content_distribution" ("post_id", "created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "content_distribution_receipt" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "delivery_id" uuid NOT NULL,
  "post_id" uuid NOT NULL,
  "channel" text NOT NULL,
  "event" text NOT NULL,
  "idempotency_key" text,
  "http_status" integer,
  "provider_ref" text,
  "provider_url" text,
  "detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "actor" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "content_distribution_receipt_delivery" ON "content_distribution_receipt" ("delivery_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "content_distribution_receipt_channel" ON "content_distribution_receipt" ("channel", "event", "created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "content_distribution_suppression" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "channel" text NOT NULL,
  "recipient_hash" text NOT NULL CHECK ("recipient_hash" ~ '^[0-9a-f]{32}$'),
  "reason" text NOT NULL CHECK ("reason" IN ('unsubscribed', 'bounced', 'complaint', 'manual')),
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "content_distribution_suppression_once" ON "content_distribution_suppression" ("channel", "recipient_hash");
