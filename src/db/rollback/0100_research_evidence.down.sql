-- Rollback of 0100_research_evidence.sql (manual). Run only after deploying code from before it: that code never reads
-- this column. Dropping it loses only the evidence records and freshness warnings of briefs stored since; the claims,
-- sources and their verified flags stay in their own columns.
ALTER TABLE "seo_editorial_research" DROP COLUMN IF EXISTS "details";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0100_research_evidence.sql';
