-- D-291 (docs/seo/decisions/D-291-weekly-reverify-published-posts.md, KAN-131): every published post whose commands
-- passed the lab before has them run again once a week, one post at a time, spread across the week
-- (reverify_published_flow, lib/editorial/reverify.ts). One row per post: the last check's verdict and results, the run
-- that holds the post now, and a person's Re-verify request. The live post itself is never changed.
-- Rollback: src/db/rollback/0094_post_reverify.down.sql (manual).
CREATE TABLE IF NOT EXISTS "seo_post_reverify" (
	"post_id" uuid PRIMARY KEY NOT NULL REFERENCES "post"("id") ON DELETE CASCADE,
	-- passed | broken | unchecked; null until the first check reports
	"verdict" text,
	-- the flow run that holds the post now (null when no check is running)
	"run_id" text,
	"claimed_at" timestamp with time zone,
	-- the last claim the schedule made (not a person's request): the spacing of the weekly round counts from it
	"due_claimed_at" timestamp with time zone,
	"checked_at" timestamp with time zone,
	"last_run_id" text,
	"commands" integer DEFAULT 0 NOT NULL,
	"passed" integer DEFAULT 0 NOT NULL,
	"broken" integer DEFAULT 0 NOT NULL,
	"unchecked" integer DEFAULT 0 NOT NULL,
	"results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"note" text,
	"broken_since" timestamp with time zone,
	"requested_at" timestamp with time zone,
	"requested_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_post_reverify_broken_idx" ON "seo_post_reverify" ("checked_at") WHERE "verdict" = 'broken';--> statement-breakpoint
-- The flow looks every hour; the web app hands it a post only when the next one is due (a week split over the posts).
INSERT INTO "seo_flow_schedules" ("name", "flow_name", "description", "cron", "timezone", "inputs", "builtin", "default_cron", "default_timezone", "default_inputs", "updated_by")
VALUES ('reverify-published-posts', 'reverify_published_flow', 'Weekly lab re-verification of published posts: every hour it asks whether the next post is due (one post at a time, spread across the week) and runs that post''s lab-verified commands again. No model is called.', '17 * * * *', 'Etc/UTC', '{}'::jsonb, true, '17 * * * *', 'Etc/UTC', '{}'::jsonb, 'migration 0094')
ON CONFLICT ("name") DO NOTHING;
