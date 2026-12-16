-- Phase 10 G-PERF-3 (docs/seo/decisions/D-349-lab-verification-records.md): a schedule slot can end `skipped` when the
-- flow's precheck says it has nothing to do (reverify_published_flow with no post due), so no run pod starts for it.
-- Widens the CHECK on seo_flow_schedules.last_status by one value; no row is rewritten. Shipped first as
-- 0102_schedule_skipped.sql (#602), renumbered because 0102 was taken; running it again is harmless (same CHECK).
-- Rollback: src/db/rollback/0103_schedule_skipped.down.sql (manual).
ALTER TABLE "seo_flow_schedules" DROP CONSTRAINT IF EXISTS "seo_flow_schedules_last_status_check";--> statement-breakpoint
ALTER TABLE "seo_flow_schedules" ADD CONSTRAINT "seo_flow_schedules_last_status_check"
  CHECK ("last_status" IN ('starting', 'started', 'already_running', 'failed', 'skipped'));
