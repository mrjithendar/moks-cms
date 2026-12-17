-- D-437 (docs/seo/decisions/D-437-git-recorded-items-keep-publication-time.md): the Git articles recorded at Published
-- on 2026-12-16 (D-373, brief.git_recorded = 'published_push') carry the post's own publication time. Their item's
-- pipeline_at and their "published" event were set to the moment they were recorded, so the editorial overview counted
-- 90 articles as published that day and the Pipeline listed them as recently published for 14 days. Only rows D-373
-- wrote are changed; the time each had is kept (brief.recorded_at, detail.recorded_at) so the rollback restores it.
-- Idempotent: a row already moved is not matched again.
UPDATE "seo_calendar_events" e
SET "detail" = coalesce(e."detail", '{}'::jsonb) || jsonb_build_object('recorded_at', e."at"), "at" = c."published_at"
FROM "seo_editorial_calendar" c
WHERE e."calendar_id" = c."id" AND c."brief" ->> 'git_recorded' = 'published_push' AND c."published_at" IS NOT NULL
  AND e."state" = 'published' AND e."actor" = 'git' AND NOT (coalesce(e."detail", '{}'::jsonb) ? 'recorded_at');--> statement-breakpoint
UPDATE "seo_editorial_calendar" c
SET "brief" = c."brief" || jsonb_build_object('recorded_at', c."pipeline_at"), "pipeline_at" = c."published_at"
WHERE c."brief" ->> 'git_recorded' = 'published_push' AND c."published_at" IS NOT NULL AND c."pipeline_state" = 'published'
  AND NOT (c."brief" ? 'recorded_at');
