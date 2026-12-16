-- Phase 12 follow-up (docs/seo/decisions/D-354-publishing-governance.md, "Optimization drafts and corrections"):
-- the append-only publishing record also covers changes to live posts that are approved as optimization drafts,
-- content-maintenance corrections (Phase 13) and automatic link drafts, and their rollbacks. Additive: one nullable
-- column, one relaxed NOT NULL with a check that keeps every row tied to a calendar item or to a draft and its post,
-- one more event, a created_at that keeps the order of records written in one transaction, and a stricter trigger. Nothing is published, approved or changed by it.
--
-- The trigger now allows exactly the personal-data erasure: who acted becomes "erased user" (actor_id null only
-- together with that), and the detail may differ from before only where an email address became "erased user".
-- Rollback: src/db/rollback/0107_publication_audit_drafts.down.sql (manual).
ALTER TABLE "seo_publication_audit" ADD COLUMN IF NOT EXISTS "draft_id" uuid;--> statement-breakpoint
ALTER TABLE "seo_publication_audit" ALTER COLUMN "calendar_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "seo_publication_audit" DROP CONSTRAINT IF EXISTS "seo_publication_audit_subject";--> statement-breakpoint
ALTER TABLE "seo_publication_audit" ADD CONSTRAINT "seo_publication_audit_subject"
  CHECK ("calendar_id" IS NOT NULL OR ("draft_id" IS NOT NULL AND "post_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "seo_publication_audit" DROP CONSTRAINT IF EXISTS "seo_publication_audit_event_check";--> statement-breakpoint
ALTER TABLE "seo_publication_audit" ADD CONSTRAINT "seo_publication_audit_event_check" CHECK ("event" IN ('approved', 'approval_cleared',
  'publish_requested', 'publish_request_withdrawn', 'publication_cancelled', 'published', 'publish_refused', 'verified',
  'verification_failed', 'follow_up_done', 'follow_up_failed', 'unpublished', 'rolled_back'));--> statement-breakpoint
-- Records written in one transaction (an approval and the publication it allows) keep the order they were written in.
ALTER TABLE "seo_publication_audit" ALTER COLUMN "created_at" SET DEFAULT clock_timestamp();--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_publication_audit_draft" ON "seo_publication_audit" ("draft_id", "created_at") WHERE "draft_id" IS NOT NULL;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "seo_publication_audit_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  addr constant text := '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}';
BEGIN
  -- The one change allowed: a personal-data erasure (lib/privacy/service.ts) replacing who acted with "erased user"
  -- and their address in the detail. What happened, to which post, version and draft, and when, never changes.
  IF TG_OP = 'UPDATE'
    AND NEW."id" = OLD."id" AND NEW."calendar_id" IS NOT DISTINCT FROM OLD."calendar_id" AND NEW."post_id" IS NOT DISTINCT FROM OLD."post_id"
    AND NEW."draft_id" IS NOT DISTINCT FROM OLD."draft_id" AND NEW."publication_id" IS NOT DISTINCT FROM OLD."publication_id"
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
$$;
