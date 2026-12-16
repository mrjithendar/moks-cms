-- Manual rollback of 0115_skill_versions.sql (KAN-183, D-393; never applied automatically). The skills themselves
-- (seo_agent_skills) are untouched and keep their current text and version counter; only the version history is
-- dropped, so Version history and Roll back disappear from Your skills until the migration runs again (it backfills
-- the then-current text as each skill's version). Deploy the code before this change first: that code writes no
-- versions and never reads this table.
DROP TRIGGER IF EXISTS "seo_agent_skill_versions_immutable" ON "seo_agent_skill_versions";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_agent_skill_versions";--> statement-breakpoint
DROP FUNCTION IF EXISTS "seo_agent_skill_versions_immutable"();--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0115_skill_versions.sql';
