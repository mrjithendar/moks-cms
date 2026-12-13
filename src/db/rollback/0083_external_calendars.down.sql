-- Rollback of 0083_external_calendars.sql (manual). Drops the connected calendars, their event links and the import
-- history. The editorial calendar (seo_editorial_calendar) was never changed, so its items and dates stay as they are.
-- Events already written to Google, Microsoft or CalDAV calendars stay there: delete them in that calendar if needed.
DROP TABLE IF EXISTS "calendar_import";--> statement-breakpoint
DROP TABLE IF EXISTS "calendar_event_link";--> statement-breakpoint
DROP TABLE IF EXISTS "calendar_connection";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0083_external_calendars.sql';
