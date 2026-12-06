-- D-180 (docs/seo/DECISIONS.md): article quality validation and the visual audit (lib/editorial/quality/).
-- seo_quality_runs: one check run of a post (a calendar draft, or any post a person checks), on the post as it was
-- (content_hash, post_version). Rules checks are written at once; the visual audit (visual_auditor_flow) and the
-- Editorial Quality Reviewer (editorial_quality_flow) report later, so `pending` names the sources not reported yet.
-- readiness: ready_for_review (every mandatory check passed) or blocked, once complete. approved_*: a person's approval
-- of that run (only a ready run of the current post can be approved).
-- seo_quality_checks: one row per check of a run, with its status (passed / failed / warning / unverified / skipped),
-- explanation, evidence, source and the check's own version.
-- seo_visual_audits: the visual audit of each image of the post in a run (one row per image).
-- seo_editorial_calendar.pipeline_state gains the value ready_for_review (no constraint on the column: text).
-- Rollback: src/db/rollback/0077_article_quality.down.sql (manual).
CREATE TABLE IF NOT EXISTS "seo_quality_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "calendar_id" uuid REFERENCES "seo_editorial_calendar"("id") ON DELETE CASCADE,
  "post_id" uuid NOT NULL REFERENCES "post"("id") ON DELETE CASCADE,
  "version" text NOT NULL,
  "content_hash" text NOT NULL,
  "post_version" integer NOT NULL,
  "trigger" text NOT NULL,
  "requested_by" text,
  "status" text DEFAULT 'running' NOT NULL,
  "readiness" text,
  "pending" text[] DEFAULT '{}'::text[] NOT NULL,
  "agent_runs" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone,
  "approved_by" text,
  "approved_at" timestamp with time zone,
  "approval_note" text,
  CONSTRAINT "seo_quality_runs_status_check" CHECK ("status" IN ('running', 'complete', 'cancelled')),
  CONSTRAINT "seo_quality_runs_readiness_check" CHECK ("readiness" IS NULL OR "readiness" IN ('ready_for_review', 'blocked')),
  CONSTRAINT "seo_quality_runs_trigger_check" CHECK ("trigger" IN ('pipeline', 'edit', 'rerun', 'manual'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_quality_runs_calendar_idx" ON "seo_quality_runs" ("calendar_id", "started_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_quality_runs_post_idx" ON "seo_quality_runs" ("post_id", "started_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_quality_runs_running_idx" ON "seo_quality_runs" ("status") WHERE "status" = 'running';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_quality_checks" (
  "id" bigserial PRIMARY KEY NOT NULL,
  "run_id" uuid NOT NULL REFERENCES "seo_quality_runs"("id") ON DELETE CASCADE,
  "check_id" text NOT NULL,
  "category" text NOT NULL,
  "mandatory" boolean NOT NULL,
  "status" text NOT NULL,
  "explanation" text NOT NULL,
  "evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "source" text NOT NULL,
  "check_version" text NOT NULL,
  "checked_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "seo_quality_checks_status_check" CHECK ("status" IN ('passed', 'failed', 'warning', 'unverified', 'skipped')),
  CONSTRAINT "seo_quality_checks_category_check" CHECK ("category" IN ('content', 'seo', 'images', 'workflow'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_quality_checks_run_check_idx" ON "seo_quality_checks" ("run_id", "check_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_visual_audits" (
  "id" bigserial PRIMARY KEY NOT NULL,
  "run_id" uuid NOT NULL REFERENCES "seo_quality_runs"("id") ON DELETE CASCADE,
  "flow_run_id" text,
  "post_id" uuid NOT NULL REFERENCES "post"("id") ON DELETE CASCADE,
  "media_id" uuid,
  "image_key" text NOT NULL,
  "src" text NOT NULL,
  "role" text NOT NULL,
  "verdict" text NOT NULL,
  "score" real,
  "aspects" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "issues" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "suggested_alt" text,
  "model" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "seo_visual_audits_verdict_check" CHECK ("verdict" IN ('pass', 'fix', 'fail', 'unverified'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_visual_audits_run_image_idx" ON "seo_visual_audits" ("run_id", "image_key");
