-- Phase 12 "Enterprise publishing governance" (docs/seo/decisions/D-354-publishing-governance.md). Additive: one new
-- append-only table, one SQL function, one nullable column, and two backfills that only ever make publishing stricter
-- or keep it as it is. Nothing is published, scheduled or unscheduled by it.
--
-- seo_publication_audit: one row per governance event of a calendar publication (approval, approval cleared, publish
--   request, request withdrawn, published, refused inside the publishing transaction, live check, follow-up work,
--   unpublished), with the post version and editorial_content_hash at that moment. Rows are never deleted and never
--   changed, except by a personal-data erasure replacing who acted with "erased user": a trigger refuses DELETE,
--   TRUNCATE and every other UPDATE. No foreign keys, so deleting a calendar item or a post keeps its
--   history. Backups restore it as `append` (lib/backup/catalog.ts).
-- editorial_text_hash(post id): editorial_content_hash without the images (the cover, the social image and the image
--   lines the image steps insert into the body). A person's publish request is bound to it (row 24 of the Phase 01
--   backlog, G-QC-4): a text edit after the request withdraws the request; images that finish meanwhile do not.
-- seo_editorial_calendar.publish_request_text_hash: the text the request approved. Pending requests get the text as it
--   is now (the closest record of what their requester saw).
-- brief.git_publish_rights (G-SEC-1): an article pushed from Git skips a person's approval (D-223) only when the push
--   came from someone with publish rights (an admin's posts:write key). Existing Git items get it only when the audit
--   log shows their last push was made with such a key; every other existing Git item now waits for one approval.
-- Rollback: src/db/rollback/0104_publishing_governance.down.sql (manual).
CREATE TABLE IF NOT EXISTS "seo_publication_audit" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "calendar_id" uuid NOT NULL,
  "post_id" uuid,
  "publication_id" uuid,
  "event" text NOT NULL CHECK ("event" IN ('approved', 'approval_cleared', 'publish_requested', 'publish_request_withdrawn',
    'publication_cancelled', 'published', 'publish_refused', 'verified', 'verification_failed', 'follow_up_done', 'follow_up_failed', 'unpublished')),
  "actor" text NOT NULL,
  "actor_id" text,
  "post_version" integer,
  "content_hash" text,
  "detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_publication_audit_calendar" ON "seo_publication_audit" ("calendar_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_publication_audit_post" ON "seo_publication_audit" ("post_id", "created_at");--> statement-breakpoint
CREATE OR REPLACE FUNCTION "seo_publication_audit_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- The one change allowed: a personal-data erasure (lib/privacy/service.ts) replacing who acted with "erased user"
  -- and redacting their address in the detail. What happened, to which version and when never changes.
  IF TG_OP = 'UPDATE'
    AND NEW."id" = OLD."id" AND NEW."calendar_id" = OLD."calendar_id" AND NEW."post_id" IS NOT DISTINCT FROM OLD."post_id"
    AND NEW."publication_id" IS NOT DISTINCT FROM OLD."publication_id" AND NEW."event" = OLD."event"
    AND NEW."post_version" IS NOT DISTINCT FROM OLD."post_version" AND NEW."content_hash" IS NOT DISTINCT FROM OLD."content_hash"
    AND NEW."created_at" = OLD."created_at"
    AND (NEW."actor" = OLD."actor" OR NEW."actor" = 'erased user')
    AND (NEW."actor_id" IS NOT DISTINCT FROM OLD."actor_id" OR NEW."actor_id" IS NULL)
    AND (NEW."detail" = OLD."detail" OR NEW."detail"::text LIKE '%erased user%')
    AND (NEW."actor" = 'erased user' OR NEW."actor_id" IS NULL OR NEW."detail" <> OLD."detail") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'seo_publication_audit is append-only: % is not allowed', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "seo_publication_audit_no_change" ON "seo_publication_audit";--> statement-breakpoint
CREATE TRIGGER "seo_publication_audit_no_change" BEFORE UPDATE OR DELETE ON "seo_publication_audit"
  FOR EACH ROW EXECUTE FUNCTION "seo_publication_audit_immutable"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "seo_publication_audit_no_truncate" ON "seo_publication_audit";--> statement-breakpoint
CREATE TRIGGER "seo_publication_audit_no_truncate" BEFORE TRUNCATE ON "seo_publication_audit"
  FOR EACH STATEMENT EXECUTE FUNCTION "seo_publication_audit_immutable"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "editorial_text_hash"("p_id" uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT md5(concat_ws(chr(31), p."collection", p."slug", p."title", p."description",
    btrim(regexp_replace(regexp_replace(p."body", '!\[[^]]*\]\([^)]*\)', '', 'g'), '\s+', ' ', 'g')), p."category",
    array_to_string(p."tags", chr(30)), p."content_type", coalesce(p."canonical_url", ''),
    coalesce(p."sources"::text, ''), coalesce(p."seo_title", ''), coalesce(p."seo_description", ''), coalesce(p."social_title", ''),
    coalesce(p."social_description", ''), p."noindex"::text, p."members_only"::text,
    coalesce(p."custom_json_ld", ''), p."sponsored"::text, coalesce(p."sponsor", '')))
  FROM "post" p WHERE p."id" = "p_id"
$$;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "publish_request_text_hash" text;--> statement-breakpoint
UPDATE "seo_editorial_calendar" SET "publish_request_text_hash" = "editorial_text_hash"("post_id")
  WHERE "publish_request_at" IS NOT NULL AND "publish_request_text_hash" IS NULL AND "post_id" IS NOT NULL;--> statement-breakpoint
UPDATE "seo_editorial_calendar" c SET "brief" = coalesce(c."brief", '{}'::jsonb) || '{"git_publish_rights": true, "git_publish_rights_from": "audit_log"}'::jsonb
WHERE c."brief" ->> 'source' = 'git' AND NOT (c."brief" ? 'git_publish_rights') AND c."post_id" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM (
      SELECT a."actor", a."actor_id" FROM "audit_log" a
      WHERE a."target" = c."post_id"::text AND a."action" IN ('post.create', 'post.update') AND a."actor" LIKE 'api:%'
      ORDER BY a."created_at" DESC LIMIT 1
    ) last
    JOIN "user" u ON u."id" = last."actor_id" AND u."role" = 'admin'
    WHERE EXISTS (SELECT 1 FROM "api_key" k WHERE 'api:' || k."prefix" = last."actor" AND k."user_id" = last."actor_id")
      AND NOT EXISTS (SELECT 1 FROM "api_key" k WHERE 'api:' || k."prefix" = last."actor" AND k."user_id" = last."actor_id" AND NOT ('posts:write' = ANY (k."scopes")))
  );--> statement-breakpoint
UPDATE "seo_editorial_calendar" SET "brief" = coalesce("brief", '{}'::jsonb) || '{"git_publish_rights": false, "git_publish_rights_from": "unknown"}'::jsonb
WHERE "brief" ->> 'source' = 'git' AND NOT ("brief" ? 'git_publish_rights');
