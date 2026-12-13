-- D-198 (docs/seo/decisions/D-198-fact-check-errors-can-be-marked-fixed.md): a person marks an AI draft's fact-check
-- error fixed in the post editor (seo_drafts.flags[i].resolved = {by, label, at}); a resolved flag never blocks the
-- content checks again (lib/editorial/draft-flags.ts blockingFlag). No schema change: flags is jsonb already.
-- Two one-off corrections (each recorded where it happened):
--   1. lab errors stored before today's rules: "command not found" (exit 127, a tool the lab lacked, D-158) and
--      "Read-only file system" (the lab could not write, D-195) are warnings now, as the lab records them today. The
--      flag keeps its text and gets "reclassified": "D-198".
--   2. validation_failed items whose note is only "The draft has N fact-check error(s)." go back to images_generated,
--      where the tick runs the content checks again: with no error left they pass, otherwise they fail with the new
--      count. History row in seo_calendar_events, actor "editorial-automation".
-- Running it again reclassifies nothing (no matching error flag is left); an item that still fails on a real error is
-- only checked once more.
-- Rollback: src/db/rollback/0088_resolved_draft_flags.down.sql (manual).
UPDATE "seo_drafts" d SET "flags" = (
    SELECT jsonb_agg(CASE
      WHEN e.f->>'severity' = 'error' AND (e.f->>'message' ~ 'Ephemeral lab \([a-z0-9-]+\) failed with exit 127: [^\n]*command not found'
        OR e.f->>'message' ~* 'Ephemeral lab \([a-z0-9-]+\) failed with exit [0-9]+: [^\n]*read-only file system')
      THEN e.f || '{"severity": "warning", "reclassified": "D-198"}'::jsonb ELSE e.f END ORDER BY e.ord)
    FROM jsonb_array_elements(d."flags") WITH ORDINALITY AS e(f, ord)),
  "updated_at" = now()
WHERE jsonb_typeof(d."flags") = 'array' AND EXISTS (
  SELECT 1 FROM jsonb_array_elements(d."flags") f
  WHERE f->>'severity' = 'error' AND (f->>'message' ~ 'Ephemeral lab \([a-z0-9-]+\) failed with exit 127: [^\n]*command not found'
    OR f->>'message' ~* 'Ephemeral lab \([a-z0-9-]+\) failed with exit [0-9]+: [^\n]*read-only file system'));--> statement-breakpoint
WITH moved AS (
  UPDATE "seo_editorial_calendar" c SET "pipeline_state" = 'images_generated',
    "pipeline_note" = 'Checked again: fact-check errors can be marked fixed, and old lab errors are warnings (D-198).',
    "pipeline_at" = now(), "updated_at" = now()
  WHERE c."pipeline_state" = 'validation_failed' AND c."status" <> 'dropped' AND c."post_id" IS NOT NULL AND c."rejected_at" IS NULL
    AND c."pipeline_note" ~ '^The draft has [0-9]+ fact-check error\(s\)\.$'
  RETURNING c."id"
)
INSERT INTO "seo_calendar_events" ("calendar_id", "state", "from_state", "note", "actor", "detail")
SELECT moved."id", 'images_generated', 'validation_failed', 'Checked again (D-198): it failed only on fact-check errors; old lab errors are warnings now and a person can mark the rest fixed. The content checks run again.',
  'editorial-automation', jsonb_build_object('recheck', 'd197_flags')
FROM moved;
