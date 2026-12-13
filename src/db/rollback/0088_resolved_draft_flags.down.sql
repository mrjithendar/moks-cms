-- Rollback of 0088_resolved_draft_flags.sql (manual). Flags reclassified by D-198 become errors again; flags a person
-- marked fixed lose the mark (they block again). The re-checked items are not moved back: their history says so, and
-- the next content check puts them where the restored flags say.
UPDATE "seo_drafts" d SET "flags" = (
    SELECT jsonb_agg(CASE
      WHEN e.f->>'reclassified' = 'D-198' THEN (e.f - 'reclassified') || '{"severity": "error"}'::jsonb
      WHEN e.f ? 'resolved' THEN e.f - 'resolved'
      ELSE e.f END ORDER BY e.ord)
    FROM jsonb_array_elements(d."flags") WITH ORDINALITY AS e(f, ord))
WHERE jsonb_typeof(d."flags") = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(d."flags") f WHERE f->>'reclassified' = 'D-198' OR f ? 'resolved');--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0088_resolved_draft_flags.sql';
