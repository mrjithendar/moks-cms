-- D-295 (docs/seo/decisions/D-295-unpublish-back-to-validated.md, KAN-128): a calendar article unpublished in the post
-- editor goes back to Validated, as Cancel publication does. Its published attempts are marked 'unpublished' so they
-- no longer count as "already published" (a new error_type value) nor hold the one-published-attempt-per-post index. The one article unpublished before this (calendar
-- item 3985513c, "systemd Services and Timers", unpublished 2026-12-14 03:39Z) takes that state, only while its post
-- is still not published. Its topic goes back to in progress, so the editorial tick re-derives and records the other
-- lifecycle fields (the publication becomes cancelled until a person approves or schedules it again).
-- First merged as 0094_unpublished_back_to_validated.sql (#507), whose number #508 had taken; renamed. Safe to run
-- again where 0094 already ran: the check and index are recreated as they are, and the item updates only while it is
-- still marked published.
-- Rollback: src/db/rollback/0095_unpublished_back_to_validated.down.sql (manual).
ALTER TABLE "seo_publications" DROP CONSTRAINT IF EXISTS "seo_publications_error_type_check";--> statement-breakpoint
ALTER TABLE "seo_publications" ADD CONSTRAINT "seo_publications_error_type_check"
  CHECK ("error_type" IS NULL OR "error_type" IN ('ineligible', 'duplicate', 'publish', 'lost', 'cancelled', 'unpublished'));--> statement-breakpoint
-- One published attempt per post that is still live: an unpublished one stays as history and does not block the next.
DROP INDEX IF EXISTS "seo_publications_one_published";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seo_publications_one_published" ON "seo_publications" ("post_id") WHERE "status" = 'published' AND "error_type" IS DISTINCT FROM 'unpublished';--> statement-breakpoint
INSERT INTO "seo_calendar_events" ("calendar_id", "state", "from_state", "note", "actor", "detail")
SELECT c."id", 'content_validated', c."pipeline_state",
  'Unpublished in the post editor on 2026-12-14. Approve or schedule it again to publish it.', 'editorial-automation',
  '{"migration": "0095", "kan": "KAN-128"}'::jsonb
FROM "seo_editorial_calendar" c JOIN "post" p ON p."id" = c."post_id"
WHERE c."id" = '3985513c-4fcb-4db5-8a53-aa929408f5a6' AND c."status" = 'published' AND p."status" <> 'published';--> statement-breakpoint
UPDATE "seo_publications" sp SET "error_type" = 'unpublished',
  "error" = 'Unpublished in the post editor on 2026-12-14. Approve or schedule it again to publish it.', "updated_at" = now()
FROM "seo_editorial_calendar" c JOIN "post" p ON p."id" = c."post_id"
WHERE sp."calendar_id" = c."id" AND sp."status" = 'published' AND sp."error_type" IS NULL
  AND c."id" = '3985513c-4fcb-4db5-8a53-aa929408f5a6' AND c."status" = 'published' AND p."status" <> 'published';--> statement-breakpoint
UPDATE "seo_editorial_calendar" c SET "status" = 'in_review', "pipeline_state" = 'content_validated',
  "pipeline_note" = 'Unpublished in the post editor on 2026-12-14. Approve or schedule it again to publish it.', "pipeline_at" = now(),
  "published_at" = NULL, "publication_cancelled_by" = 'editorial-automation', "publication_cancelled_at" = now(),
  "publication_cancelled_reason" = 'Unpublished in the post editor', "schedule_origin" = 'person', "publish_attempts" = 0,
  "next_publish_at" = NULL, "topic_state" = 'in_progress', "lifecycle_at" = now(), "updated_at" = now()
FROM "post" p
WHERE p."id" = c."post_id" AND c."id" = '3985513c-4fcb-4db5-8a53-aa929408f5a6' AND c."status" = 'published' AND p."status" <> 'published';
