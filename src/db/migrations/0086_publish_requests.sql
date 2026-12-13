-- D-192 (docs/seo/decisions/D-192-a-wait-is-not-a-failure-publish-readiness.md): a person's Publish / Schedule that only
-- waits for something that clears on its own is recorded, not failed, and two one-off re-checks of items stopped by
-- causes that are fixed now.
-- seo_editorial_calendar.publish_request_*: a person's pending request to publish (publish_now) or schedule (schedule)
--   the item's post, made while it waited only for image jobs, quality checks, the visual audit, the draft being written
--   or its time (lib/editorial/eligibility.ts SELF_CLEARING). The publish tick (publication.ts publishRequestsTick)
--   carries it out in that person's name once publicationEligibility() passes, or withdraws it with the reasons when a
--   hold or refusal appears. publish_request_at null: no request.
-- One-off re-checks (each recorded in the item's history, seo_calendar_events, actor "editorial-automation"):
--   1. validation_failed items whose note holds only "sources.N.publisher: Too small" issues (a source without a
--      publisher, accepted since D-188) go back to images_generated, where the tick runs the content checks again;
--   2. research_failed / generation_failed items whose note says "researcher truncated: output cut off at max_tokens"
--      (the researcher's limit is an owner setting since D-189) go back to calendar_created with writingDeferred, which
--      the tick's startDueDrafts writes (researches) at once. Only items with a date and no written post: the ones the
--      tick picks up.
-- Running it again changes nothing: the moved items are no longer in those states.
-- Rollback: src/db/rollback/0086_publish_requests.down.sql (manual).
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "publish_request_by" text REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "publish_request_by_label" text;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "publish_request_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "publish_request_mode" text
  CHECK ("publish_request_mode" IS NULL OR "publish_request_mode" IN ('publish_now', 'schedule'));--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "publish_request_publish_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "publish_request_source" text
  CHECK ("publish_request_source" IS NULL OR "publish_request_source" IN ('approve', 'schedule', 'review', 'editor', 'quality'));--> statement-breakpoint
ALTER TABLE "seo_editorial_calendar" ADD COLUMN IF NOT EXISTS "publish_request_note" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seo_editorial_calendar_publish_request_idx" ON "seo_editorial_calendar" ("publish_request_at") WHERE "publish_request_at" IS NOT NULL;--> statement-breakpoint
WITH picked AS (
  SELECT c."id", c."pipeline_note" AS old_note FROM "seo_editorial_calendar" c
  WHERE c."pipeline_state" = 'validation_failed' AND c."status" <> 'dropped' AND c."post_id" IS NOT NULL AND c."rejected_at" IS NULL
    AND EXISTS (SELECT 1 FROM regexp_split_to_table(regexp_replace(c."pipeline_note", '^(Not scheduled|Not published at its time): ', ''), ' · ') part
      WHERE part ~ '^sources\.[0-9]+\.publisher: Too small')
    AND NOT EXISTS (SELECT 1 FROM regexp_split_to_table(regexp_replace(c."pipeline_note", '^(Not scheduled|Not published at its time): ', ''), ' · ') part
      WHERE part !~ '^sources\.[0-9]+\.publisher: Too small'
        AND part NOT IN ('This calendar post cannot be scheduled yet.', 'This calendar post cannot be published yet.'))
), moved AS (
  UPDATE "seo_editorial_calendar" c SET "pipeline_state" = 'images_generated',
    "pipeline_note" = 'Checked again: a source without a publisher is accepted since D-188.',
    "status" = CASE WHEN c."status" IN ('suggested', 'approved', 'drafting') THEN 'in_review' ELSE c."status" END,
    "pipeline_at" = now(), "updated_at" = now()
  FROM picked WHERE c."id" = picked."id" AND c."pipeline_state" = 'validation_failed'
  RETURNING c."id", picked.old_note
)
INSERT INTO "seo_calendar_events" ("calendar_id", "state", "from_state", "note", "actor", "detail")
SELECT moved."id", 'images_generated', 'validation_failed', 'Checked again (D-192): it failed only on sources without a publisher, which D-188 accepts. The content checks run again.',
  'editorial-automation', jsonb_build_object('recheck', 'd188_publisher', 'previousNote', left(moved.old_note, 1000))
FROM moved;--> statement-breakpoint
WITH picked AS (
  SELECT c."id", c."pipeline_state" AS old_state, c."pipeline_note" AS old_note FROM "seo_editorial_calendar" c
  LEFT JOIN "post" p ON p."id" = c."post_id" AND p."deleted_at" IS NULL
  WHERE c."pipeline_state" IN ('research_failed', 'generation_failed') AND c."status" NOT IN ('dropped', 'published')
    AND c."pipeline_note" LIKE '%researcher truncated: output cut off at max_tokens%'
    AND c."target_date" IS NOT NULL
    AND (p."id" IS NULL OR ltrim(p."body") LIKE '> Draft created from the SEO editorial calendar%')
    AND NOT EXISTS (SELECT 1 FROM "seo_drafts" d WHERE d."calendar_id" = c."id" AND d."status" = 'generating')
), moved AS (
  UPDATE "seo_editorial_calendar" c SET "pipeline_state" = 'calendar_created',
    "brief" = coalesce(c."brief", '{}'::jsonb) || '{"writingDeferred": true}'::jsonb,
    "pipeline_note" = 'Queued for research again: the researcher output limit is an owner setting now (D-189).',
    "pipeline_at" = now(), "updated_at" = now()
  FROM picked WHERE c."id" = picked."id" AND c."pipeline_state" = picked.old_state
  RETURNING c."id", picked.old_state, picked.old_note
)
INSERT INTO "seo_calendar_events" ("calendar_id", "state", "from_state", "note", "actor", "detail")
SELECT moved."id", 'calendar_created', moved.old_state, 'Queued for research again (D-192): the research was cut off at the researcher''s output limit, which is an owner setting since D-189.',
  'editorial-automation', jsonb_build_object('recheck', 'd189_truncated', 'previousNote', left(moved.old_note, 1000))
FROM moved;
