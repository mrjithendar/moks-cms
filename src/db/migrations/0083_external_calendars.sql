-- External calendars (D-186): the admin connects Google Calendar, Microsoft 365 (Outlook / Teams) or an iCal (CalDAV)
-- calendar, and the editorial calendar's dates live there. Additive only: seo_editorial_calendar and its data are not
-- touched, so the rollback (src/db/rollback/0083_external_calendars.down.sql) only drops the three tables below.
CREATE TABLE IF NOT EXISTS "calendar_connection" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "provider" text NOT NULL CHECK ("provider" IN ('google', 'microsoft', 'caldav', 'ics')),
  "label" text NOT NULL,
  "account" text,
  "calendar_id" text,
  "calendar_name" text,
  "calendar_url" text,
  "credentials" jsonb,
  "active" boolean NOT NULL DEFAULT false,
  "create_items" boolean NOT NULL DEFAULT false,
  "created_by" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "last_sync_at" timestamptz,
  "last_sync_error" text,
  "last_sync_summary" jsonb
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "calendar_connection_one_active_idx" ON "calendar_connection" ("active") WHERE "active";--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "calendar_event_link" (
  "connection_id" uuid NOT NULL REFERENCES "calendar_connection"("id") ON DELETE CASCADE,
  "item_id" uuid NOT NULL REFERENCES "seo_editorial_calendar"("id") ON DELETE CASCADE,
  "external_id" text NOT NULL,
  "etag" text,
  "synced_date" date,
  "synced_time" time,
  "synced_title" text,
  "synced_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("connection_id", "item_id")
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "calendar_event_link_external_idx" ON "calendar_event_link" ("connection_id", "external_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "calendar_import" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "source" jsonb NOT NULL,
  "destination_id" uuid REFERENCES "calendar_connection"("id") ON DELETE SET NULL,
  "range_from" date,
  "range_to" date,
  "dry_run" boolean NOT NULL DEFAULT false,
  "counts" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "errors" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "created_by" text,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
