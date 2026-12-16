-- D-366 (docs/seo/decisions/D-366-every-git-draft-in-the-calendar.md): drafts made from the site's repository before
-- every Git draft got a calendar item (the content sync at server start, pushes from before D-199, re-pushes of such a
-- draft) get their calendar item with source git now, so the Calendar's Source = GitHub filter finds them.
--
-- Which posts: a draft or in-review post, not in the trash, whose file is in the content ledger (bundled_import: every
-- content/{blog,news,projects}/<slug>.mdx file the server found in the site's content), and that belongs to no calendar
-- item that is not dropped. Nothing else is touched: no post, no published article, no crew draft.
--
-- Each item is parked (git-import.ts parkGitItem): "Planned" with no date (calendar_created), no images, no checks, no
-- flow started, no publish rights; brief.git_parked = 'migration_0108' marks it. Its history gets one event that says
-- where it came from. Running it again adds nothing (fingerprint git:<collection>/<slug>, on conflict do nothing).
-- Rollback: src/db/rollback/0108_git_drafts_in_calendar.down.sql (manual) deletes the items still parked.
WITH candidates AS (
  SELECT p.id AS post_id, p.title, p.collection, p.slug, p.category, p.author_id
  FROM "post" p
  JOIN "bundled_import" b ON b.collection = p.collection AND b.slug = p.slug
  WHERE p.status IN ('draft', 'review') AND p.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM "seo_editorial_calendar" c WHERE c.post_id = p.id AND c.status <> 'dropped')
),
inserted AS (
  INSERT INTO "seo_editorial_calendar" (fingerprint, title, status, kind, category, priority_score, priority_band, brief, evidence, owner_id, post_id,
    pipeline_note, validation_override_by, validation_override_at, validation_override_reason)
  SELECT 'git:' || c.collection || '/' || c.slug, left(c.title, 200), 'in_review', 'editorial_idea', c.category, 0, 'low',
    jsonb_build_object('notes', '', 'source', 'git', 'collection', c.collection, 'slug', c.slug, 'file', c.collection || '/' || c.slug || '.mdx',
      'git_parked', 'migration_0108', 'git_publish_rights', false, 'git_pushed_by', 'migration 0108'),
    '[]'::jsonb, c.author_id, c.post_id,
    'From Git, not prepared yet: images and checks start when its file is pushed again with a change, or when you choose Add images and check.',
    'git', now(), 'source: git (written by the author in the site''s repository)'
  FROM candidates c
  ON CONFLICT (fingerprint) DO NOTHING
  RETURNING id, post_id, brief
)
INSERT INTO "seo_calendar_events" (calendar_id, state, note, actor, detail)
SELECT i.id, 'calendar_created',
  'Added from Git by migration 0108: a draft from the site''s repository that had no calendar item. Nothing was prepared.',
  'git', jsonb_build_object('source', 'git', 'postId', i.post_id, 'file', i.brief ->> 'file', 'evidence', 'bundled_import', 'migration', '0108_git_drafts_in_calendar')
FROM inserted i;
