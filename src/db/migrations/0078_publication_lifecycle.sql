-- D-181 (docs/seo/DECISIONS.md, docs/seo/EDITORIAL_AUTOMATION.md "Publication and lifecycle"): publish_flow publishes
-- calendar posts, and every calendar item carries five independent lifecycle fields with a history.
-- seo_editorial_calendar:
--   topic_state        new | validated | scheduled | in_progress | completed | cancelled (the topic; "scheduled" is the
--                      calendar date, never the publication time)
--   validation_state   new | processing | valid | invalid | held | failed (the topic's validation: its candidate's validation_status, 0075 / D-178, or a person's override with a reason)
--   draft_state        not_started | researching | drafting | generating_assets | validating | needs_attention |
--                      ready_for_review | approved | rejected | cancelled
--   asset_state        pending | generating | generated | auditing | verified | needs_attention | failed
--   publication_state  not_scheduled | planned | awaiting_approval | approved | scheduled | publishing | published |
--                      failed | cancelled (the post's publication, separate from the calendar date)
--   lifecycle_at       when one of them last changed
--   approved_by / approved_by_label / approved_at / approval_source / approval_note / approved_content_hash: the
--                      person's editorial approval of the post as it was (editorial_content_hash); any later edit of what
--                      readers see makes it stale. approval_source: approve (the Approve button), schedule (a person's
--                      Schedule), review (Approve & publish in the review queue), editor (Publish in the post editor),
--                      quality (an admin's Approve in the quality review, D-180).
--   rejected_by / rejected_at / rejected_reason: a person sent the draft back; an edit after it reopens the draft
--   validation_override_by / _at / _reason: a person marked the topic validated (a reason is required)
--   publication_cancelled_by / _at / _reason: a person cancelled the publication; publication_url: the public address
-- seo_lifecycle_events: every change of one of the five fields: who or what made it, why, and whether it followed the
--   allowed transitions (detail.outOfOrder when it did not).
-- seo_publications: one row per publication attempt of a calendar item. At most one attempt in progress per item
--   (pending or claimed) and at most one published row per post: two replicas, a retry or a second flow can never
--   publish a post twice. claimed attempts hold a lease; the web tick recovers an attempt whose lease ran out.
-- seo_flow_runs.triggered_by gains 'publication' (the web's publication tick starting publish_flow for a calendar item).
-- editorial_content_hash(post id): what an approval is bound to (the fields readers and search engines see).
-- Existing rows get the states their pipeline state, post and topic validation give; posts a person scheduled keep that
-- person's scheduling as their approval (D-94: scheduling is the person's approval of the draft as it is).
-- Rollback: src/db/rollback/0078_publication_lifecycle.down.sql (manual).
CREATE OR REPLACE FUNCTION "editorial_content_hash"("p_id" uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT md5(concat_ws(chr(31), p."collection", p."slug", p."title", p."description", p."body", p."category",
    array_to_string(p."tags", chr(30)), p."content_type", coalesce(p."canonical_url", ''), coalesce(p."featured_image"::text, ''),
    coalesce(p."sources"::text, ''), coalesce(p."seo_title", ''), coalesce(p."seo_description", ''), coalesce(p."social_title", ''),
    coalesce(p."social_description", ''), coalesce(p."social_image"::text, ''), p."noindex"::text, p."members_only"::text,
    coalesce(p."custom_json_ld", ''), p."sponsored"::text, coalesce(p."sponsor", '')))
  FROM "post" p WHERE p."id" = "p_id"
$$;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "topic_state" text DEFAULT 'new' NOT NULL
  CHECK ("topic_state" IN ('new', 'validated', 'scheduled', 'in_progress', 'completed', 'cancelled'));--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "validation_state" text DEFAULT 'new' NOT NULL
  CHECK ("validation_state" IN ('new', 'processing', 'valid', 'invalid', 'held', 'failed'));--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "draft_state" text DEFAULT 'not_started' NOT NULL
  CHECK ("draft_state" IN ('not_started', 'researching', 'drafting', 'generating_assets', 'validating', 'needs_attention', 'ready_for_review', 'approved', 'rejected', 'cancelled'));--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "asset_state" text DEFAULT 'pending' NOT NULL
  CHECK ("asset_state" IN ('pending', 'generating', 'generated', 'auditing', 'verified', 'needs_attention', 'failed'));--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "publication_state" text DEFAULT 'not_scheduled' NOT NULL
  CHECK ("publication_state" IN ('not_scheduled', 'planned', 'awaiting_approval', 'approved', 'scheduled', 'publishing', 'published', 'failed', 'cancelled'));--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "lifecycle_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "approved_by" text REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "approved_by_label" text;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "approval_source" text
  CHECK ("approval_source" IS NULL OR "approval_source" IN ('approve', 'schedule', 'review', 'editor', 'quality'));--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "approval_note" text;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "approved_content_hash" text;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "rejected_by" text;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "rejected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "rejected_reason" text;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "validation_override_by" text;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "validation_override_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "validation_override_reason" text;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "publication_cancelled_by" text;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "publication_cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "publication_cancelled_reason" text;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "publication_url" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_editorial_calendar_publication_idx" ON "seo_editorial_calendar" ("publication_state", "lifecycle_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_lifecycle_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"calendar_id" uuid NOT NULL REFERENCES "seo_editorial_calendar"("id") ON DELETE CASCADE,
	"field" text NOT NULL CHECK ("field" IN ('topic', 'validation', 'draft', 'asset', 'publication')),
	"from_state" text,
	"to_state" text NOT NULL,
	"actor" text NOT NULL,
	"reason" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_lifecycle_events_item_idx" ON "seo_lifecycle_events" ("calendar_id", "at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_lifecycle_events_at_idx" ON "seo_lifecycle_events" ("at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_publications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"calendar_id" uuid NOT NULL REFERENCES "seo_editorial_calendar"("id") ON DELETE CASCADE,
	"post_id" uuid NOT NULL REFERENCES "post"("id") ON DELETE CASCADE,
	"attempt" integer DEFAULT 1 NOT NULL,
	"trigger" text NOT NULL CHECK ("trigger" IN ('schedule', 'retry', 'review', 'editor')),
	"requested_by" text NOT NULL,
	"executor" text DEFAULT 'flow' NOT NULL CHECK ("executor" IN ('flow', 'web')),
	"status" text DEFAULT 'pending' NOT NULL CHECK ("status" IN ('pending', 'claimed', 'published', 'failed', 'cancelled')),
	"run_id" text,
	"claimed_at" timestamp with time zone,
	"lease_until" timestamp with time zone,
	"published_at" timestamp with time zone,
	"public_url" text,
	"post_version" integer,
	"eligibility" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"verification" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"error_type" text CHECK ("error_type" IS NULL OR "error_type" IN ('ineligible', 'duplicate', 'publish', 'lost', 'cancelled')),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_publications_one_active" ON "seo_publications" ("calendar_id") WHERE "status" IN ('pending', 'claimed');--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_publications_one_published" ON "seo_publications" ("post_id") WHERE "status" = 'published';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_publications_item_idx" ON "seo_publications" ("calendar_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_publications_lease_idx" ON "seo_publications" ("lease_until") WHERE "status" IN ('pending', 'claimed');--> statement-breakpoint
ALTER TABLE "seo_flow_runs" DROP CONSTRAINT IF EXISTS "seo_flow_runs_triggered_by_check";--> statement-breakpoint
ALTER TABLE "seo_flow_runs" ADD CONSTRAINT "seo_flow_runs_triggered_by_check"
  CHECK ("triggered_by" IN ('cron', 'manual', 'approval', 'flow', 'mcp', 'event', 'publication')) NOT VALID;--> statement-breakpoint
ALTER TABLE "seo_flow_runs" VALIDATE CONSTRAINT "seo_flow_runs_triggered_by_check";--> statement-breakpoint
-- Approvals that already exist: an admin's Schedule (D-94) of a post that is still scheduled or already published.
UPDATE "seo_editorial_calendar" c SET "approved_by" = u."id", "approved_by_label" = coalesce(u."email", u."id"), "approved_at" = c."updated_at",
  "approval_source" = 'schedule', "approved_content_hash" = "editorial_content_hash"(c."post_id")
FROM "post" p, "user" u
WHERE p."id" = c."post_id" AND p."deleted_at" IS NULL AND p."status" IN ('scheduled', 'published') AND c."schedule_origin" = 'person'
  AND u."id" = c."scheduled_by" AND u."role" = 'admin' AND c."approved_by" IS NULL;--> statement-breakpoint
-- The five states from what exists now (the same rules as lib/editorial/lifecycle.ts deriveLifecycle; tests compare them).
UPDATE "seo_editorial_calendar" c SET
  "validation_state" = coalesce((
    SELECT CASE
      WHEN t."validation_status" = 'new' AND t."validation_claimed_by" IS NOT NULL THEN 'processing'
      ELSE t."validation_status" END
    FROM "seo_topic_candidates" t WHERE t."calendar_id" = c."id" ORDER BY t."updated_at" DESC LIMIT 1), 'new');--> statement-breakpoint
UPDATE "seo_editorial_calendar" c SET
  "topic_state" = CASE
    WHEN c."status" = 'published' OR c."pipeline_state" = 'published' OR p."status" = 'published' THEN 'completed'
    WHEN c."status" = 'dropped' OR c."pipeline_state" = 'cancelled' THEN 'cancelled'
    WHEN c."pipeline_state" NOT IN ('topic_selected', 'calendar_created') THEN 'in_progress'
    WHEN c."target_date" IS NOT NULL THEN 'scheduled'
    WHEN c."validation_state" = 'valid' THEN 'validated'
    ELSE 'new' END,
  "draft_state" = CASE
    WHEN c."status" = 'published' OR c."pipeline_state" = 'published' OR p."status" = 'published' THEN 'approved'
    WHEN c."status" = 'dropped' OR c."pipeline_state" = 'cancelled' THEN 'cancelled'
    WHEN c."pipeline_state" IN ('topic_selected', 'calendar_created') THEN 'not_started'
    WHEN c."pipeline_state" = 'article_research' THEN 'drafting'
    WHEN c."pipeline_state" IN ('research_failed', 'generation_failed', 'image_generation_failed', 'validation_failed') THEN 'needs_attention'
    WHEN c."pipeline_state" = 'article_drafted' THEN 'generating_assets'
    WHEN c."pipeline_state" = 'images_generated' THEN 'validating'
    WHEN c."approved_by" IS NOT NULL THEN 'approved'
    ELSE 'ready_for_review' END,
  "asset_state" = CASE
    WHEN c."pipeline_state" IN ('topic_selected', 'calendar_created', 'article_research', 'research_failed', 'generation_failed') THEN 'pending'
    WHEN c."pipeline_state" = 'article_drafted' THEN 'generating'
    WHEN c."pipeline_state" = 'image_generation_failed' THEN 'failed'
    WHEN c."pipeline_state" = 'cancelled' THEN CASE WHEN p."featured_image" IS NOT NULL THEN 'generated' ELSE 'pending' END
    ELSE 'generated' END,
  "publication_state" = CASE
    WHEN c."status" = 'published' OR c."pipeline_state" = 'published' OR p."status" = 'published' THEN 'published'
    WHEN c."status" = 'dropped' OR c."pipeline_state" = 'cancelled' THEN 'cancelled'
    WHEN c."pipeline_state" = 'publish_failed' THEN 'failed'
    WHEN p."status" = 'scheduled' AND c."approved_by" IS NOT NULL THEN 'scheduled'
    WHEN p."status" = 'scheduled' OR c."pipeline_state" IN ('ready_for_review', 'content_validated', 'scheduled') THEN 'awaiting_approval'
    WHEN c."target_date" IS NOT NULL THEN 'planned'
    ELSE 'not_scheduled' END
FROM "seo_editorial_calendar" c2
LEFT JOIN "post" p ON p."id" = c2."post_id" AND p."deleted_at" IS NULL
WHERE c2."id" = c."id";
