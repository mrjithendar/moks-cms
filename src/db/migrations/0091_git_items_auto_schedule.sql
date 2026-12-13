-- D-223 (docs/seo/decisions/D-223-git-articles-schedule-themselves.md): articles pushed from Git are scheduled by the
-- pipeline once their checks pass. Items made before were marked schedule_origin 'person' (D-199) without a person
-- scheduling them: that mark goes, so the tick schedules them. Items a person scheduled (scheduled_by set) keep it.
-- Rollback: src/db/rollback/0091_git_items_auto_schedule.down.sql (manual).
UPDATE "seo_editorial_calendar" SET "schedule_origin" = NULL, "updated_at" = now()
WHERE "brief" ->> 'source' = 'git' AND "schedule_origin" = 'person' AND "scheduled_by" IS NULL
  AND "status" NOT IN ('published', 'dropped');
