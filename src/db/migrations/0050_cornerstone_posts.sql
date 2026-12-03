-- D-127 (docs/seo/DECISIONS.md): cornerstone articles, the site's key articles, flagged in the post editor (Search
-- appearance → Cornerstone article). Internal linking gives cornerstone targets the owner's priority bonus (Settings →
-- Content & links), and a cornerstone article not substantively updated for a while becomes a reminder in
-- Recommendations and the weekly briefing. Additive: a constant default, so the post table is not rewritten.
-- Rollback: src/db/rollback/0050_cornerstone_posts.down.sql (manual).
ALTER TABLE "post" ADD COLUMN IF NOT EXISTS "cornerstone" boolean DEFAULT false NOT NULL;
