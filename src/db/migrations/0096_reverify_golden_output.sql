-- D-299 (docs/seo/decisions/D-299-reverify-golden-output.md, KAN-134): each re-verified command has one golden output,
-- its latest good one (no history): the stdout of its latest passing lab recording, or the output an editor accepted
-- after it. The weekly re-verification (D-291) compares each passing run with it; a difference is drift, a warning.
-- `golden` holds only accepted outputs, one per command (`mode\ncommand` → output, acceptedAt, acceptedBy); `drift`
-- counts the commands that drifted at the last check. Live posts are untouched.
-- Rollback: src/db/rollback/0096_reverify_golden_output.down.sql (manual).
ALTER TABLE "seo_post_reverify" ADD COLUMN IF NOT EXISTS "golden" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_post_reverify" ADD COLUMN IF NOT EXISTS "drift" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_post_reverify_drift_idx" ON "seo_post_reverify" ("checked_at") WHERE "drift" > 0;
