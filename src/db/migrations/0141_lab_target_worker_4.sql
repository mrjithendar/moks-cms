-- KAN-188 / KAN-192 / KAN-203 / D-440 (docs/seo/decisions/D-440-lab-jobs-run-on-worker-4.md): the Lab target row
-- `linux-lab` now names the K3s worker worker-4 and its placement selector (worker-4's hostname and the GUI capability
-- label). The id stays `linux-lab`, so runs, evidence and settings that point at it are untouched. Only the name and the
-- shown selector change, and only while they still hold 0119's values (an admin's later rename is kept).
UPDATE "lab_target"
SET "name" = 'worker-4 (K3s worker, Linux GUI Lab)',
    "selector" = '{"kubernetes.io/hostname": "worker-4", "moks.io/gui": "true"}'::jsonb,
    "health" = 'unknown',
    "updated_at" = now()
WHERE "id" = 'linux-lab'
  AND "selector" = '{"moks.io/workload": "lab", "moks.io/gui": "true", "moks.io/platform": "linux"}'::jsonb;
