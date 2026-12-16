-- Rollback of 0107_publication_audit_drafts.sql (manual). Run only after deploying code from before it: that code
-- writes no draft records. The records of optimization drafts, corrections and their rollbacks (calendar_id null) are
-- removed so calendar_id can be NOT NULL again; export them first if they must be kept:
--   \copy (select * from seo_publication_audit where calendar_id is null order by created_at) to 'draft_audit.csv' csv header
ALTER TABLE "seo_publication_audit" DISABLE TRIGGER "seo_publication_audit_no_change";--> statement-breakpoint
DELETE FROM "seo_publication_audit" WHERE "calendar_id" IS NULL OR "event" = 'rolled_back';--> statement-breakpoint
ALTER TABLE "seo_publication_audit" ENABLE TRIGGER "seo_publication_audit_no_change";--> statement-breakpoint
DROP INDEX IF EXISTS "seo_publication_audit_draft";--> statement-breakpoint
ALTER TABLE "seo_publication_audit" ALTER COLUMN "created_at" SET DEFAULT now();--> statement-breakpoint
ALTER TABLE "seo_publication_audit" DROP CONSTRAINT IF EXISTS "seo_publication_audit_subject";--> statement-breakpoint
ALTER TABLE "seo_publication_audit" ALTER COLUMN "calendar_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_publication_audit" DROP COLUMN IF EXISTS "draft_id";--> statement-breakpoint
ALTER TABLE "seo_publication_audit" DROP CONSTRAINT IF EXISTS "seo_publication_audit_event_check";--> statement-breakpoint
ALTER TABLE "seo_publication_audit" ADD CONSTRAINT "seo_publication_audit_event_check" CHECK ("event" IN ('approved', 'approval_cleared',
  'publish_requested', 'publish_request_withdrawn', 'publication_cancelled', 'published', 'publish_refused', 'verified',
  'verification_failed', 'follow_up_done', 'follow_up_failed', 'unpublished'));--> statement-breakpoint
-- The erasure-only trigger, without the draft column (it stays as strict as 0107 made it).
CREATE OR REPLACE FUNCTION "seo_publication_audit_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  addr constant text := '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}';
BEGIN
  -- The one change allowed: a personal-data erasure (lib/privacy/service.ts) replacing who acted with "erased user"
  -- and their address in the detail. What happened, to which post and version, and when, never changes.
  IF TG_OP = 'UPDATE'
    AND NEW."id" = OLD."id" AND NEW."calendar_id" = OLD."calendar_id" AND NEW."post_id" IS NOT DISTINCT FROM OLD."post_id"
    AND NEW."publication_id" IS NOT DISTINCT FROM OLD."publication_id"
    AND NEW."event" = OLD."event" AND NEW."post_version" IS NOT DISTINCT FROM OLD."post_version"
    AND NEW."content_hash" IS NOT DISTINCT FROM OLD."content_hash" AND NEW."created_at" = OLD."created_at"
    AND (NEW."actor" = OLD."actor" OR NEW."actor" = 'erased user')
    AND (NEW."actor_id" IS NOT DISTINCT FROM OLD."actor_id" OR (NEW."actor_id" IS NULL AND NEW."actor" = 'erased user'))
    AND (NEW."detail" = OLD."detail"
      OR regexp_replace(NEW."detail"::text, addr, 'erased user', 'g') = regexp_replace(OLD."detail"::text, addr, 'erased user', 'g'))
    AND (NEW."actor" IS DISTINCT FROM OLD."actor" OR NEW."actor_id" IS DISTINCT FROM OLD."actor_id" OR NEW."detail" IS DISTINCT FROM OLD."detail") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'seo_publication_audit is append-only: % is not allowed', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0107_publication_audit_drafts.sql';
