-- KAN-222 / D-427 (docs/seo/decisions/D-427-ranking-changes-content-decay-and-overlap.md): pages that need attention
-- (sustained loss, volatility, overlapping search intent) found by the attention scan (src/lib/seo-intel/attention).
-- Additive only: two new tables, nothing existing changes. A finding becomes, at most, one pending suggestion in the
-- existing review queue (seo_recommendations, same fingerprint on every scan); these tables keep which issue it is,
-- the Calendar item it is attached to (an existing item, never a new one), what each scan saw, and, for a suggestion an
-- admin accepted, the windows before and after the refresh as an observation (no causation is recorded or claimed).
-- Nothing here rewrites, drafts or publishes anything. Settings (pause, thresholds) are the `setting` row
-- "seo_attention". Rollback: src/db/rollback/0136_seo_attention.down.sql (drops the two tables; the suggestions and
-- the editorial decisions on them stay in seo_recommendations).
CREATE TABLE IF NOT EXISTS "seo_attention_scan" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "as_of" date,
  "trigger" text DEFAULT 'manual' NOT NULL,
  "actor" text,
  "paused" boolean DEFAULT false NOT NULL,
  "method_version" text NOT NULL,
  "threshold_version" text NOT NULL,
  "thresholds" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "evaluations" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_attention_scan_started_idx" ON "seo_attention_scan" ("started_at" DESC);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_attention_issue" (
  "issue_key" text PRIMARY KEY NOT NULL,
  "kind" text NOT NULL,
  "page" text NOT NULL,
  "article_id" uuid REFERENCES "post"("id") ON DELETE SET NULL,
  "query" text,
  "state" text DEFAULT 'open' NOT NULL,
  "score" double precision DEFAULT 0 NOT NULL,
  "confidence" text DEFAULT 'low' NOT NULL,
  "baseline" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "affected_queries" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "annotations" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "recommendation_id" uuid REFERENCES "seo_recommendations"("id") ON DELETE SET NULL,
  "calendar_id" uuid REFERENCES "seo_editorial_calendar"("id") ON DELETE SET NULL,
  "last_scan_id" uuid REFERENCES "seo_attention_scan"("id") ON DELETE SET NULL,
  "seen_count" integer DEFAULT 1 NOT NULL,
  "first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "resolved_at" timestamp with time zone,
  "accepted_at" timestamp with time zone,
  "accepted_by" text,
  "before_window" jsonb,
  "after_window" jsonb,
  CONSTRAINT "seo_attention_issue_kind_check" CHECK ("kind" IN ('sustained_loss', 'cannibalisation', 'volatility')),
  CONSTRAINT "seo_attention_issue_state_check" CHECK ("state" IN ('open', 'resolved')),
  CONSTRAINT "seo_attention_issue_confidence_check" CHECK ("confidence" IN ('high', 'medium', 'low'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_attention_issue_state_idx" ON "seo_attention_issue" ("state", "score" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_attention_issue_recommendation_idx" ON "seo_attention_issue" ("recommendation_id");
