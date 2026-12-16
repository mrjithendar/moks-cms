-- Phase 13 "Self-maintaining technical content" (docs/seo/decisions/D-353-self-maintaining-technical-content.md).
-- Additive only: three new tables, nothing existing is rewritten. Live posts are never changed by any of them.
--
-- seo_content_dependencies: the content dependency inventory, what each published article depends on (pinned
--   packages, container images, Kubernetes APIs, tools its commands run, documentation and GitHub repositories), read
--   from the article's text by deterministic rules (lib/editorial/dependencies.ts). `latest_version` is the newest
--   release the official registry reported (release-versions.ts, D-214); a change there points at every article that
--   uses the package (the (kind, name) index).
-- seo_post_maintenance: one row per published article: its maintenance status (one of eight), the signals behind it,
--   the versions its lab-verified commands pin (shown to readers with the last verification date), and a proposed
--   correction while it is regression-tested in the lab and then reviewed as an ordinary optimisation draft.
-- seo_post_maintenance_events: minimal audit records (no command output: the golden-output policy, D-299, keeps one
--   output per command on seo_post_reverify) of scans, dependency changes, verification runs and corrections.
-- Rollback: src/db/rollback/0103_content_maintenance.down.sql (manual).
CREATE TABLE IF NOT EXISTS "seo_content_dependencies" (
	"post_id" uuid NOT NULL REFERENCES "post"("id") ON DELETE CASCADE,
	"key" text NOT NULL CHECK (char_length("key") BETWEEN 1 AND 700),
	"kind" text NOT NULL CHECK ("kind" IN ('package', 'image', 'k8s_api', 'tool', 'doc', 'github_repo')),
	"ecosystem" text,
	"name" text NOT NULL,
	"version" text,
	"ref" text DEFAULT '' NOT NULL,
	"block" text,
	"verified" boolean DEFAULT false NOT NULL,
	"post_version" integer NOT NULL,
	"latest_version" text,
	"latest_checked_at" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	PRIMARY KEY ("post_id", "key")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_content_dependencies_name_idx" ON "seo_content_dependencies" ("kind", "ecosystem", "name");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_post_maintenance" (
	"post_id" uuid PRIMARY KEY NOT NULL REFERENCES "post"("id") ON DELETE CASCADE,
	"status" text DEFAULT 'current' NOT NULL CHECK ("status" IN ('current', 'verification_due', 'potentially_outdated', 'broken_example', 'documentation_changed', 'refresh_recommended', 'correction_proposed', 'awaiting_approval')),
	"signals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tested_versions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_verified_at" timestamp with time zone,
	"inventory_version" integer,
	-- the proposed correction: change set, substituted commands, its state (testing | passed | failed) and results
	"correction" jsonb,
	-- the re-verification run that tests the correction now (seo_post_reverify.run_id while it holds the post)
	"correction_run_id" text,
	"draft_id" uuid REFERENCES "seo_drafts"("id") ON DELETE SET NULL,
	-- fingerprints of corrections an editor rejected: never proposed again for the same article version
	"dismissed" jsonb DEFAULT '[]'::jsonb NOT NULL,
	-- substitutions of corrections an editor approved and published ({from, to}): the post's lab recordings are re-run
	-- with them, so a corrected command keeps being re-verified (reverify.ts)
	"applied_fixes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"scanned_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_post_maintenance_status_idx" ON "seo_post_maintenance" ("status", "updated_at") WHERE "status" <> 'current';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seo_post_maintenance_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"post_id" uuid NOT NULL REFERENCES "post"("id") ON DELETE CASCADE,
	"kind" text NOT NULL CHECK ("kind" IN ('dependency_changed', 'reverification_requested', 'verification_run', 'correction_proposed', 'correction_tested', 'correction_submitted', 'correction_applied', 'correction_discarded', 'status_changed')),
	"run_id" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_post_maintenance_events_post_idx" ON "seo_post_maintenance_events" ("post_id", "created_at" DESC);
