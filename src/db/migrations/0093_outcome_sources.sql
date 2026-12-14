-- D-283 (docs/seo/decisions/D-283-one-source-rule.md, KAN-104 E): Results takes an article's calendar source from
-- seo_topic_outcomes.source, which was the raw brief source: null when the item had none (Results showed "Unknown"
-- while the Calendar showed "Editorial idea"), and "ask"/"promotion" unmapped. Recorded rows take the Calendar's rule
-- (lib/editorial/source-sql.ts calendarSourceSql); new rows are recorded with it.
-- Rollback: src/db/rollback/0093_outcome_sources.down.sql (manual).
UPDATE "seo_topic_outcomes" o SET "source" = s."source", "updated_at" = now()
FROM (
  SELECT c."id", CASE
    WHEN c."brief" ->> 'source' IN ('ml', 'analytics', 'x', 'news', 'discovery', 'manual', 'git') THEN c."brief" ->> 'source'
    WHEN c."brief" ->> 'source' IN ('ask', 'promotion') THEN 'ai'
    WHEN c."kind" = 'measured' THEN 'measured'
    ELSE 'editorial' END AS "source"
  FROM "seo_editorial_calendar" c
) s
WHERE s."id" = o."calendar_id" AND o."source" IS DISTINCT FROM s."source";
