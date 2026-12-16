-- KAN-190 / D-404 (docs/seo/decisions/D-404-lab-runner-registration.md, docs/engineering/lab-runner-protocol.md): the
-- registered MOKS Lab runner. A new table only: nothing existing changes. The partial unique index allows one runner
-- that is not unregistered at a time. Rollback: src/db/rollback/0118_lab_runner.down.sql (drops the table).
CREATE TABLE IF NOT EXISTS "lab_runner" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "credential_hash" text NOT NULL,
  "credential_prefix" text NOT NULL,
  "version" text DEFAULT '' NOT NULL,
  "capabilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "host" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "registered_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "registered_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_heartbeat_at" timestamp with time zone,
  "unregistered_at" timestamp with time zone,
  CONSTRAINT "lab_runner_name_unique" UNIQUE("name"),
  CONSTRAINT "lab_runner_credential_hash_unique" UNIQUE("credential_hash"),
  CONSTRAINT "lab_runner_status_check" CHECK ("status" IN ('active', 'paused', 'unregistered'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lab_runner_one_registered" ON "lab_runner" ((true)) WHERE "status" <> 'unregistered';
