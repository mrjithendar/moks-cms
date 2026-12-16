-- KAN-192 / KAN-203 / D-406 (docs/seo/decisions/D-406-lab-targets-and-linux-lab-routing.md): Lab execution targets.
-- A new table only: 0118's `lab_runner` is left exactly as it is (its rows, if any, stay as history and are linked, not
-- moved). `linux-lab` is the only target that can be enabled: a Kubernetes node target with the dedicated worker's
-- three labels. Windows and external targets can be recorded for later but never enabled (CHECK below); where Lab pods
-- run is fixed in the Lab Manager's code, not read from here. Rollback: src/db/rollback/0119_lab_target.down.sql.
CREATE TABLE IF NOT EXISTS "lab_target" (
  "id" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "os" text DEFAULT 'linux' NOT NULL,
  "connection" text DEFAULT 'kubernetes-node' NOT NULL,
  "selector" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "hostname" text,
  "credential_ref" text,
  "capabilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "concurrency" integer DEFAULT 2 NOT NULL,
  "timeout_seconds" integer DEFAULT 1800 NOT NULL,
  "enabled" boolean DEFAULT false NOT NULL,
  "maintenance" boolean DEFAULT false NOT NULL,
  "health" text DEFAULT 'unknown' NOT NULL,
  "health_detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "health_checked_at" timestamp with time zone,
  "legacy_runner_id" uuid,
  "created_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lab_target_id_check" CHECK ("id" ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  CONSTRAINT "lab_target_os_check" CHECK ("os" IN ('linux', 'windows')),
  CONSTRAINT "lab_target_connection_check" CHECK ("connection" IN ('kubernetes-node', 'external')),
  CONSTRAINT "lab_target_health_check" CHECK ("health" IN ('unknown', 'ready', 'not_ready', 'cordoned', 'absent', 'misconfigured', 'unsupported')),
  CONSTRAINT "lab_target_concurrency_check" CHECK ("concurrency" BETWEEN 1 AND 16),
  CONSTRAINT "lab_target_timeout_check" CHECK ("timeout_seconds" BETWEEN 60 AND 7200),
  CONSTRAINT "lab_target_enabled_check" CHECK (NOT "enabled" OR ("id" = 'linux-lab' AND "os" = 'linux' AND "connection" = 'kubernetes-node'))
);--> statement-breakpoint
-- The one target: the dedicated linux-lab K3s worker (D-405). Enabled, so the Lab Manager may dispatch to it once the
-- worker is joined; while it is not joined, Lab runs queue (D-406). An existing row (a re-run) is left alone.
INSERT INTO "lab_target" ("id", "name", "os", "connection", "selector", "concurrency", "timeout_seconds", "enabled", "capabilities")
VALUES (
  'linux-lab', 'linux-lab (dedicated K3s worker)', 'linux', 'kubernetes-node',
  '{"moks.io/workload": "lab", "moks.io/gui": "true", "moks.io/platform": "linux"}'::jsonb, 2, 1800, true, '[]'::jsonb
)
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint
-- KAN-203: a runner registered under 0118 (none in production: it was never deployed) is linked to linux-lab as
-- history. Its row and credential hash stay in lab_runner untouched; its self-reported capabilities are not copied,
-- because only probes and the Kubernetes API verify a capability now.
UPDATE "lab_target" SET "legacy_runner_id" = (
  SELECT "id" FROM "lab_runner" WHERE "name" = 'linux-lab' ORDER BY "registered_at" DESC LIMIT 1
)
WHERE "id" = 'linux-lab' AND "legacy_runner_id" IS NULL;
