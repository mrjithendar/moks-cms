-- Rollback of 0119_lab_target.sql (KAN-192, D-406): drops the Lab targets. Nothing else depends on the table;
-- lab_runner (0118) is untouched by 0119 and by this rollback. The Lab Manager then dispatches as if linux-lab were
-- enabled (it cannot read the row), still only to the dedicated worker. Prefer disabling the target in the CMS: that
-- keeps its records.
DROP TABLE IF EXISTS "lab_target";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0119_lab_target.sql';
