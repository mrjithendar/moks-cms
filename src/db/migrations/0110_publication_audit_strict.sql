-- KAN-184 (docs/seo/decisions/D-383-publishing-approval-integrity.md): the append-only publishing record keeps no
-- free update path. 0107 allowed any change to the detail that read the same once every email address in both texts
-- was replaced, so one address could be swapped for another (eve@… to mallory@…). The one change allowed is now
-- exactly the personal-data erasure: who acted becomes "erased user" (actor_id null only together with that), and the
-- detail may change only by replacing one address that is in the record, every time it appears, with "erased user".
-- The erasure (lib/privacy/service.ts) names the address it erases in the transaction-local setting
-- moks.erased_address; addresses found in the record are tried too, for an erasure run by hand. DELETE and TRUNCATE
-- stay refused. Replaces one function; no table, row or index changes, so nothing is published, approved or changed.
-- Rollback: src/db/rollback/0110_publication_audit_strict.down.sql (manual; restores the 0107 function).
CREATE OR REPLACE FUNCTION "seo_publication_audit_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  addr constant text := '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}';
  hint text := nullif(current_setting('moks.erased_address', true), '');
  candidate text;
  erased jsonb;
BEGIN
  IF TG_OP = 'UPDATE'
    AND NEW."id" = OLD."id" AND NEW."calendar_id" IS NOT DISTINCT FROM OLD."calendar_id" AND NEW."post_id" IS NOT DISTINCT FROM OLD."post_id"
    AND NEW."draft_id" IS NOT DISTINCT FROM OLD."draft_id" AND NEW."publication_id" IS NOT DISTINCT FROM OLD."publication_id"
    AND NEW."event" = OLD."event" AND NEW."post_version" IS NOT DISTINCT FROM OLD."post_version"
    AND NEW."content_hash" IS NOT DISTINCT FROM OLD."content_hash" AND NEW."created_at" = OLD."created_at"
    AND (NEW."actor" = OLD."actor" OR NEW."actor" = 'erased user')
    AND (NEW."actor_id" IS NOT DISTINCT FROM OLD."actor_id" OR (NEW."actor_id" IS NULL AND NEW."actor" = 'erased user'))
    AND (NEW."actor" IS DISTINCT FROM OLD."actor" OR NEW."actor_id" IS DISTINCT FROM OLD."actor_id" OR NEW."detail" IS DISTINCT FROM OLD."detail") THEN
    IF NEW."detail" IS NOT DISTINCT FROM OLD."detail" THEN
      RETURN NEW;
    END IF;
    IF OLD."detail" IS NOT NULL AND NEW."detail" IS NOT NULL THEN
      FOR candidate IN
        SELECT c FROM (
          SELECT lower(hint) AS c WHERE hint IS NOT NULL AND hint ~ ('^' || addr || '$')
          UNION
          SELECT DISTINCT lower(m[1]) FROM regexp_matches(OLD."detail"::text, '(' || addr || ')', 'g') AS m
        ) AS candidates
      LOOP
        BEGIN
          -- The address as a literal pattern (every character that is not a letter, digit or @ escaped).
          erased := regexp_replace(OLD."detail"::text, regexp_replace(candidate, '([^A-Za-z0-9@])', '\\\1', 'g'), 'erased user', 'gi')::jsonb;
        EXCEPTION WHEN others THEN
          erased := NULL;
        END;
        IF erased IS NOT NULL AND erased IS DISTINCT FROM OLD."detail" AND NEW."detail" = erased THEN
          RETURN NEW;
        END IF;
      END LOOP;
    END IF;
  END IF;
  RAISE EXCEPTION 'seo_publication_audit is append-only: % is not allowed', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$fn$;
