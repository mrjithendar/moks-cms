-- KAN-239: ranking and scheduling (schedule_topic_flow) also run on a timer, every 30 minutes, beside the event triggers
-- that start them after topic discovery and validation. The ranking, the per-run cap and the publishing settings are
-- unchanged. The schedule's precheck (seo-agent app/schedules.py schedule_precheck) starts no run pod when no valid
-- topic waits for a date or while editorial automation is paused, so this row adds no model calls and no spend.
-- Added only when no schedule for schedule_topic_flow exists: one an admin made keeps its own cron (they can change it
-- in AI & automation → Schedules). armed_at defaults to now(), so the first slot is the next half hour.
INSERT INTO "seo_flow_schedules" ("name", "flow_name", "description", "cron", "timezone", "inputs", "builtin", "default_cron", "default_timezone", "default_inputs", "updated_by")
SELECT 'schedule-topics', 'schedule_topic_flow', 'Ranks the valid topics and schedules the best ones every 30 minutes (Topic ranking decides how many a run; your publishing settings decide the dates). Skipped while no valid topic waits for a date or editorial automation is paused.', '*/30 * * * *', 'Etc/UTC', '{}'::jsonb, true, '*/30 * * * *', 'Etc/UTC', '{}'::jsonb, 'migration 0142'
WHERE NOT EXISTS (SELECT 1 FROM "seo_flow_schedules" WHERE "flow_name" = 'schedule_topic_flow')
ON CONFLICT ("name") DO NOTHING;
