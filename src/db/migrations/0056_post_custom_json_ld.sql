-- D-130 (docs/seo/DECISIONS.md): extra schema.org JSON-LD per post, typed in the post editor (Search appearance →
-- Custom structured data). Checked when saved and when the page is rendered (src/lib/seo/custom-jsonld.ts: allowed
-- types, 16 KiB, never the page's own nodes) and emitted as its own JSON-LD script. Null = none.
-- Additive: a nullable column without a default, so the post table is not rewritten.
-- Rollback: src/db/rollback/0056_post_custom_json_ld.down.sql (manual).
ALTER TABLE "post" ADD COLUMN IF NOT EXISTS "custom_json_ld" text;
