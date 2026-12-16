-- Manual rollback of 0110_publication_audit_strict.sql (KAN-184, D-383). Restores the 0107 trigger function, which
-- allows a detail change that swaps one email address for another. Run only together with code from before 0110; the
-- erasure's moks.erased_address setting is then ignored. No rows change.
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
$$;--> statement-breakpoint
DELETE FROM schema_migrations WHERE name = '0110_publication_audit_strict.sql';
