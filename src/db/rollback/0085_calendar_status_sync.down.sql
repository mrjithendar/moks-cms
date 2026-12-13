-- Rollback of 0085_calendar_status_sync.sql (manual). The repair is a data correction: the statuses it replaced contradicted
-- the rows' pipeline state, and the app (D-188) would correct them again on the next move or calendar load, so they are not
-- restored. Only the ledger row goes, so the migration can be applied again (it changes nothing the second time).
DELETE FROM "schema_migrations" WHERE "name" = '0085_calendar_status_sync.sql';
