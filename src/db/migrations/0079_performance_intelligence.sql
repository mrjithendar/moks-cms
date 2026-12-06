-- D-182 (docs/seo/PERFORMANCE_INTELLIGENCE.md): SEO strategy and content performance intelligence. Two CrewAI flows,
-- seo_strategist_flow and content_performance_audit_flow, read the synced Search Console, GA4 and DataForSEO data and
-- published content, and only recommend. Nothing here changes a post.
--   seo_performance_reports   one row per run of either flow: the periods it compared, how fresh each data source was,
--                             what the analysis said after the evidence check, and what the check left out
--   seo_performance_articles  one row per article in a content performance report: its metrics for the window and the
--                             window before (each value marked actual, estimate or missing), its labels and, for the
--                             articles analysed in depth, the analyst's findings
--   seo_recommendations.origin     'rules' (every recommendation before D-182) or 'crew' (made by one of these flows).
--                                  A crew recommendation feeds a draft only once a person approves it
--   seo_recommendations.report_id  the report a crew recommendation came from
--   seo_recommendation_evidence.basis  actual (measured by Search Console, GA4, DataForSEO's live rank check or the
--                                      CMS), estimate (search volume, difficulty, CPC, intent labels, CTR yardsticks)
--                                      or missing (the data does not cover the period). Null on rows from before D-182
-- Additive. Rollback: src/db/rollback/0079_performance_intelligence.down.sql (manual).
CREATE TABLE IF NOT EXISTS "seo_performance_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL CHECK ("kind" IN ('seo_strategy', 'content_performance')),
	"window_days" integer CHECK ("window_days" IS NULL OR "window_days" IN (7, 30, 60, 90)),
	"run_id" text,
	"status" text NOT NULL CHECK ("status" IN ('complete', 'partial', 'no_data', 'failed')),
	"as_of" date,
	"periods" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"freshness" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"analysis" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"check" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"usage" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"recommendations" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_performance_reports_kind_created_idx" ON "seo_performance_reports" ("kind", "created_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_performance_reports_run_idx" ON "seo_performance_reports" ("run_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_performance_articles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"report_id" uuid NOT NULL REFERENCES "seo_performance_reports"("id") ON DELETE CASCADE,
	"article_id" uuid NOT NULL REFERENCES "post"("id") ON DELETE CASCADE,
	"path" text NOT NULL,
	"labels" text[] DEFAULT '{}'::text[] NOT NULL,
	"metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"deep" boolean DEFAULT false NOT NULL,
	"health" text,
	"summary" text,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"refresh_needed" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	UNIQUE ("report_id", "article_id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_performance_articles_article_idx" ON "seo_performance_articles" ("article_id", "created_at" DESC);--> statement-breakpoint
ALTER TABLE "seo_recommendations" ADD COLUMN IF NOT EXISTS "origin" text DEFAULT 'rules' NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_recommendations" DROP CONSTRAINT IF EXISTS "seo_recommendations_origin_check";--> statement-breakpoint
ALTER TABLE "seo_recommendations" ADD CONSTRAINT "seo_recommendations_origin_check" CHECK ("origin" IN ('rules', 'crew'));--> statement-breakpoint
ALTER TABLE "seo_recommendations" ADD COLUMN IF NOT EXISTS "report_id" uuid REFERENCES "seo_performance_reports"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_recommendations_report_idx" ON "seo_recommendations" ("report_id") WHERE "report_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_recommendation_evidence" ADD COLUMN IF NOT EXISTS "basis" text;--> statement-breakpoint
ALTER TABLE "seo_recommendation_evidence" DROP CONSTRAINT IF EXISTS "seo_recommendation_evidence_basis_check";--> statement-breakpoint
ALTER TABLE "seo_recommendation_evidence" ADD CONSTRAINT "seo_recommendation_evidence_basis_check" CHECK ("basis" IS NULL OR "basis" IN ('actual', 'estimate', 'missing'));
