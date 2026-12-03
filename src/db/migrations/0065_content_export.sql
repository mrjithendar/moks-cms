-- Portable content export (D-138): an export that includes media files is built by a background job (job kind
-- content_export) into the media bucket under jithendar/www/tmp/exports/ and downloaded through a short-lived presigned
-- link; this table tracks it (options, progress, the archive's key and size, when it expires). Exports without media
-- files are streamed to the browser and leave no row. backup_run is not reused: its operation and status checks, its
-- one-operation-at-a-time queue and the Backups page all assume a backup, a verification or a restore.
-- New table only; nothing existing changes. Rollback: src/db/rollback/0065_content_export.down.sql.
CREATE TABLE IF NOT EXISTS "content_export" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL CHECK ("status" IN ('pending', 'running', 'completed', 'failed', 'cancelled', 'expired')),
  "options" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "progress" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "object_key" text,
  "filename" text,
  "size_bytes" bigint,
  "error" text,
  "cancel_requested" boolean DEFAULT false NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "requested_by_id" text REFERENCES "user"("id") ON DELETE SET NULL,
  "requested_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "started_at" timestamp with time zone,
  "finished_at" timestamp with time zone,
  "expires_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "content_export_created_idx" ON "content_export" ("created_at");
