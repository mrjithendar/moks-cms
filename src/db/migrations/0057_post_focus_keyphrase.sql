-- D-134 (docs/seo/DECISIONS.md): an optional focus keyphrase per post, typed in the post editor (SEO & readability
-- panel). The editor's live analysis checks where it appears (title, SEO title, meta description, slug, first
-- paragraph, a subheading); readers never see it. Additive: a nullable column without a default, so the post table is
-- not rewritten. Rollback: src/db/rollback/0057_post_focus_keyphrase.down.sql (manual).
ALTER TABLE "post" ADD COLUMN IF NOT EXISTS "focus_keyphrase" text;
