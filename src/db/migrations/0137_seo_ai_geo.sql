-- KAN-223 / D-428 (docs/seo/decisions/D-428-ai-search-visibility-measurement.md): measured AI search visibility on top
-- of AI visibility (0031: seo_ai_prompts, seo_ai_answers, unchanged). Additive only: five new tables.
-- - seo_ai_query_set / seo_ai_query_set_item: versioned query sets (intent, locale, market, the verified page meant to
--   answer). Activating a version is the editorial review; an earlier version can be restored; none is ever deleted
--   once reviewed.
-- - seo_ai_budget_approval: an admin's approval of a budget for paid queries of one query set version (estimate from
--   billed history or a stated assumption, cap, validity). The weekly job asks nothing without one.
-- - seo_ai_collection_run: what each paid run planned, collected and spent (sampling coverage).
-- - seo_ai_observation: one dated observation per query, assistant and day (API or reviewed manual entry) with model,
--   query set version, canonical cited URLs, mention type (linked_citation | unlinked_mention | absent | unavailable)
--   and the citations rejected because the provider did not return them.
-- seo_ai_observation has no foreign keys on purpose: dated observations outlive the query sets, runs and answers they
-- came from (the ticket's rollback keeps them).
-- Nothing here publishes, edits a post or calls a provider. Rollback: src/db/rollback/0137_seo_ai_geo.down.sql (drops the
-- budget approvals, runs and query sets; dated observations are kept unless the manual line there is run).
CREATE TABLE IF NOT EXISTS "seo_ai_query_set" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "version" integer NOT NULL,
  "label" text NOT NULL,
  "note" text,
  "status" text DEFAULT 'draft' NOT NULL,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "reviewed_by" text,
  "reviewed_at" timestamp with time zone,
  "activated_at" timestamp with time zone,
  "retired_at" timestamp with time zone,
  "restored_from" integer,
  CONSTRAINT "seo_ai_query_set_version_key" UNIQUE ("version"),
  CONSTRAINT "seo_ai_query_set_status_check" CHECK ("status" IN ('draft', 'active', 'retired'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_ai_query_set_one_active" ON "seo_ai_query_set" ("status") WHERE "status" = 'active';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_ai_query_set_item" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "set_id" uuid NOT NULL REFERENCES "seo_ai_query_set"("id") ON DELETE CASCADE,
  "position" integer DEFAULT 0 NOT NULL,
  "query" text NOT NULL,
  "intent" text NOT NULL,
  "locale" text DEFAULT 'en' NOT NULL,
  "market" text DEFAULT 'global' NOT NULL,
  "target_path" text,
  "prompt_id" uuid REFERENCES "seo_ai_prompts"("id") ON DELETE SET NULL,
  CONSTRAINT "seo_ai_query_set_item_intent_check" CHECK ("intent" IN ('informational', 'how_to', 'comparison', 'troubleshooting', 'navigational', 'commercial'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_ai_query_set_item_query_key" ON "seo_ai_query_set_item" ("set_id", lower("query"));--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_ai_budget_approval" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "query_set_id" uuid NOT NULL REFERENCES "seo_ai_query_set"("id") ON DELETE CASCADE,
  "query_version" integer NOT NULL,
  "providers" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "unit_costs" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "runs" integer NOT NULL,
  "estimate_usd" double precision NOT NULL,
  "max_usd" double precision NOT NULL,
  "spent_usd" double precision DEFAULT 0 NOT NULL,
  "valid_from" timestamp with time zone NOT NULL,
  "valid_until" timestamp with time zone NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "note" text,
  "requested_by" text,
  "requested_at" timestamp with time zone DEFAULT now() NOT NULL,
  "decided_by" text,
  "decided_at" timestamp with time zone,
  "decision_note" text,
  CONSTRAINT "seo_ai_budget_approval_status_check" CHECK ("status" IN ('pending', 'approved', 'rejected', 'revoked')),
  CONSTRAINT "seo_ai_budget_approval_amounts_check" CHECK ("max_usd" > 0 AND "estimate_usd" >= 0 AND "spent_usd" >= 0 AND "runs" > 0)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_ai_budget_approval_set_idx" ON "seo_ai_budget_approval" ("query_set_id", "status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_ai_collection_run" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "query_set_id" uuid REFERENCES "seo_ai_query_set"("id") ON DELETE SET NULL,
  "query_version" integer,
  "approval_id" uuid REFERENCES "seo_ai_budget_approval"("id") ON DELETE SET NULL,
  "trigger" text,
  "run_on" date NOT NULL,
  "providers" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "not_collected" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "planned" integer DEFAULT 0 NOT NULL,
  "collected" integer DEFAULT 0 NOT NULL,
  "unavailable" integer DEFAULT 0 NOT NULL,
  "estimate_usd" double precision DEFAULT 0 NOT NULL,
  "spent_usd" double precision DEFAULT 0 NOT NULL,
  "status" text DEFAULT 'running' NOT NULL,
  "note" text,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_ai_collection_run_day_idx" ON "seo_ai_collection_run" ("run_on");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_ai_observation" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "observed_on" date NOT NULL,
  "method" text NOT NULL,
  "provider" text NOT NULL,
  "model" text,
  "query_set_id" uuid,
  "query_version" integer,
  "item_id" uuid,
  "prompt_id" uuid,
  "query" text NOT NULL,
  "intent" text,
  "locale" text,
  "market" text,
  "run_id" uuid,
  "answer_id" uuid,
  "mention_type" text NOT NULL,
  "canonical_cited_urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "cited_urls_raw" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "rejected_citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "mention" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "unavailable_reason" text,
  "answer_excerpt" text,
  "evidence" text,
  "review_state" text DEFAULT 'accepted' NOT NULL,
  "entered_by" text,
  "reviewed_by" text,
  "reviewed_at" timestamp with time zone,
  "review_note" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "seo_ai_observation_method_check" CHECK ("method" IN ('api', 'manual')),
  CONSTRAINT "seo_ai_observation_mention_check" CHECK ("mention_type" IN ('linked_citation', 'unlinked_mention', 'absent', 'unavailable')),
  CONSTRAINT "seo_ai_observation_review_check" CHECK ("review_state" IN ('accepted', 'pending_review', 'rejected')),
  CONSTRAINT "seo_ai_observation_unavailable_check" CHECK ("mention_type" <> 'unavailable' OR "unavailable_reason" IS NOT NULL)
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_ai_observation_answer_key" ON "seo_ai_observation" ("answer_id") WHERE "answer_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_ai_observation_day_idx" ON "seo_ai_observation" ("observed_on", "provider");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_ai_observation_item_idx" ON "seo_ai_observation" ("item_id", "observed_on");
