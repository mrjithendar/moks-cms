-- Rollback of 0141_lab_target_worker_4.sql (D-440): puts back 0119's name and selector on the linux-lab row, only
-- where 0141 set them. Nothing else changes.
UPDATE "lab_target"
SET "name" = 'linux-lab (dedicated K3s worker)',
    "selector" = '{"moks.io/workload": "lab", "moks.io/gui": "true", "moks.io/platform": "linux"}'::jsonb,
    "health" = 'unknown',
    "updated_at" = now()
WHERE "id" = 'linux-lab'
  AND "selector" = '{"kubernetes.io/hostname": "worker-4", "moks.io/gui": "true"}'::jsonb;--> statement-breakpoint
DELETE FROM schema_migrations WHERE name = '0141_lab_target_worker_4.sql';
