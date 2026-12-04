-- D-150 (docs/seo/DECISIONS.md): topic discovery for the editorial automation.
-- seo_trend_snapshots: what each X request returned (a trend list for a place, or a search for one query), kept for
-- analysis and velocity: counts, engagement sums, how many posts the spam and quality filters dropped. No post text
-- and no credential is stored; sample posts are kept as ids and links only.
-- seo_topic_candidates: one row per discovered topic (X trends and searches, news clusters, Search Console gaps,
-- content ideas), merged across sources and runs (fingerprint; the discovery flow also merges by meaning). `signals`
-- holds the raw measurements each source gave; ranking (`score`, `factors`, `explanation`, `model_version`) and the
-- decision (`status`, `decided_at`) come with topic ranking. `calendar_id` links the entry it became.
-- Rollback: src/db/rollback/0069_editorial_discovery.down.sql (manual).
CREATE TABLE IF NOT EXISTS "seo_trend_snapshots" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"run_id" text,
	"source" text DEFAULT 'x' NOT NULL,
	"kind" text NOT NULL CHECK ("kind" IN ('trends', 'search', 'counts')),
	"query" text NOT NULL,
	"label" text,
	"woeid" integer,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"post_count" integer,
	"engagement" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sampled" integer DEFAULT 0 NOT NULL,
	"filtered" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_trend_snapshots_query_idx" ON "seo_trend_snapshots" ("kind", "query", "fetched_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_trend_snapshots_fetched_idx" ON "seo_trend_snapshots" ("fetched_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_topic_candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fingerprint" text NOT NULL UNIQUE,
	"title" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"keywords" text[] DEFAULT '{}'::text[] NOT NULL,
	"category" text,
	"time_sensitive" boolean DEFAULT false NOT NULL,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"signals" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"site_match" jsonb,
	"status" text DEFAULT 'discovered' NOT NULL CHECK ("status" IN ('discovered', 'selected', 'rejected', 'scheduled', 'expired')),
	"score" double precision,
	"factors" jsonb,
	"explanation" text,
	"model_version" text,
	"decided_at" timestamp with time zone,
	"calendar_id" uuid REFERENCES "seo_editorial_calendar"("id") ON DELETE SET NULL,
	"first_run_id" text,
	"last_run_id" text,
	"seen_count" integer DEFAULT 1 NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_topic_candidates_status_idx" ON "seo_topic_candidates" ("status", "last_seen_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_topic_candidates_calendar_idx" ON "seo_topic_candidates" ("calendar_id");
