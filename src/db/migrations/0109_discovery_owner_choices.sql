-- D-372 (docs/seo/decisions/D-372-discovery-owner-choices.md): the topic discovery changes the owner chose on
-- 2026-12-15 ("Do all the recommended stuff", Phase 04 production readiness, docs/engineering/topic-discovery-yield.md):
--   1. content sources: the projects' own feeds (Istio news, Prometheus blog, Argo project blog, PyPI release feeds
--      for langchain, crewai, mcp and litellm) are switched on, and the six GitHub API sources they replace are
--      switched off;
--   2. DataForSEO seed keywords: "devops" and "aws updates" give way to "mcp server", "ai agent framework",
--      "kubernetes security" and "llm inference kubernetes" (a new seedRefreshId, as a save from the settings page);
--   3. X: two discovery searches (MCP & AI Agents, Kubernetes & EKS), X asked once a day (1440 minutes);
--   4. X topic spikes: 10 topics instead of 14 (Python & FastAPI Tooling, Platform Engineering, GitHub Actions & CI/CD
--      and Terraform & OpenTofu removed), so X stays under the 500-request monthly cap.
-- Nothing else changes: topic discovery stays as switched on or off, and no cap, budget or threshold moves.
-- Gate: it applies only to the site whose seed keywords are still exactly the seven the owner reviewed. Anywhere else
-- (a fresh database, another site, or seeds already edited by hand) the first statement records nothing and every
-- later statement finds no gate row, so nothing changes. Each later step also checks that its own value is still the
-- one reviewed, so a hand edit made since is kept.
-- The gate row in audit_log keeps the values before the change; the manual rollback
-- (src/db/rollback/0109_discovery_owner_choices.down.sql) restores them from it.
INSERT INTO "audit_log" ("actor", "action", "target", "detail", "severity")
SELECT 'migration 0109', 'migration.0109.discovery_owner_choices', 'setting:editorial_discovery',
  jsonb_build_object(
    'discovery', d."value",
    'seo_x_topics', (SELECT s."value" #> '{x,topics}' FROM "setting" AS s WHERE s."key" = 'seo'),
    'sources', (SELECT COALESCE(jsonb_agg(jsonb_build_object('url', n."url", 'enabled', n."enabled") ORDER BY n."url"), '[]'::jsonb) FROM "news_sources" AS n
      WHERE n."deleted_at" IS NULL AND (n."url" IN ('https://istio.io/latest/news/feed.xml', 'https://prometheus.io/blog/feed.xml', 'https://blog.argoproj.io/feed',
        'https://pypi.org/rss/project/langchain/releases.xml', 'https://pypi.org/rss/project/crewai/releases.xml', 'https://pypi.org/rss/project/mcp/releases.xml', 'https://pypi.org/rss/project/litellm/releases.xml')
        OR n."url" LIKE 'https://api.github.com/repos/istio/istio/releases%' OR n."url" LIKE 'https://api.github.com/repos/prometheus/prometheus/releases%'
        OR n."url" LIKE 'https://api.github.com/repos/argoproj/argo-cd/releases%' OR n."url" LIKE 'https://api.github.com/repos/langchain-ai/langchain/releases%'
        OR n."url" LIKE 'https://api.github.com/repos/crewAIInc/crewAI/releases%' OR n."url" LIKE 'https://api.github.com/repos/modelcontextprotocol/python-sdk/releases%')))
  ,'notice'
FROM "setting" AS d
WHERE d."key" = 'editorial_discovery'
  AND jsonb_typeof(d."value" #> '{dataforseo,seeds}') = 'array'
  AND d."value" #> '{dataforseo,seeds}' @> '["kubernetes gateway api istio","argocd app of apps","terraform aws eks","opentelemetry kubernetes","litellm kubernetes","devops","aws updates"]'::jsonb
  AND jsonb_array_length(d."value" #> '{dataforseo,seeds}') = 7
  AND NOT EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'migration.0109.discovery_owner_choices');--> statement-breakpoint
-- 2. Seed keywords.
UPDATE "setting" SET
  "value" = jsonb_set("value", '{dataforseo,seeds}', '["kubernetes gateway api istio","argocd app of apps","terraform aws eks","opentelemetry kubernetes","litellm kubernetes","mcp server","ai agent framework","kubernetes security","llm inference kubernetes"]'::jsonb)
    || jsonb_build_object('seedRefreshId', gen_random_uuid()::text),
  "updated_at" = now(), "updated_by" = NULL
WHERE "key" = 'editorial_discovery'
  AND EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'migration.0109.discovery_owner_choices')
  AND jsonb_array_length("value" #> '{dataforseo,seeds}') = 7
  AND "value" #> '{dataforseo,seeds}' @> '["devops","aws updates"]'::jsonb;--> statement-breakpoint
-- 3. X discovery searches and interval (missing keys mean the defaults: no searches, 360 minutes).
UPDATE "setting" SET
  "value" = "value" || jsonb_build_object('x', COALESCE("value" -> 'x', '{}'::jsonb) || jsonb_build_object('queries', '["MCP & AI Agents | (\"Model Context Protocol\" OR \"MCP server\" OR \"Claude MCP\") -is:retweet lang:en","Kubernetes & EKS | (Kubernetes OR \"Amazon EKS\" OR \"k8s\") (release OR CVE OR outage OR update) -is:retweet lang:en"]'::jsonb)),
  "updated_at" = now(), "updated_by" = NULL
WHERE "key" = 'editorial_discovery'
  AND EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'migration.0109.discovery_owner_choices')
  AND COALESCE("value" #> '{x,queries}', '[]'::jsonb) = '[]'::jsonb;--> statement-breakpoint
UPDATE "setting" SET
  "value" = "value" || jsonb_build_object('intervals', COALESCE("value" -> 'intervals', '{}'::jsonb) || '{"x":1440}'::jsonb),
  "updated_at" = now(), "updated_by" = NULL
WHERE "key" = 'editorial_discovery'
  AND EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'migration.0109.discovery_owner_choices')
  AND COALESCE("value" #>> '{intervals,x}', '360') = '360';--> statement-breakpoint
-- 4. X topic spikes: drop four topics by their label, keeping the others in order.
UPDATE "setting" SET
  "value" = jsonb_set("value", '{x,topics}', (
    SELECT COALESCE(jsonb_agg(t.v ORDER BY t.i), '[]'::jsonb) FROM jsonb_array_elements("value" #> '{x,topics}') WITH ORDINALITY AS t(v, i)
    WHERE NOT (jsonb_typeof(t.v) = 'string' AND btrim(split_part(t.v #>> '{}', '|', 1)) IN ('Python & FastAPI Tooling', 'Platform Engineering', 'GitHub Actions & CI/CD', 'Terraform & OpenTofu')))),
  "updated_at" = now(), "updated_by" = NULL
WHERE "key" = 'seo'
  AND EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'migration.0109.discovery_owner_choices')
  AND jsonb_typeof("value" #> '{x,topics}') = 'array'
  AND (SELECT count(*) FROM jsonb_array_elements("value" #> '{x,topics}') AS t(v)
       WHERE jsonb_typeof(t.v) = 'string' AND btrim(split_part(t.v #>> '{}', '|', 1)) IN ('Python & FastAPI Tooling', 'Platform Engineering', 'GitHub Actions & CI/CD', 'Terraform & OpenTofu')) = 4;--> statement-breakpoint
-- 1. Content sources: add the projects' feeds that are missing (switched on), switch on those already there, and
-- switch off the GitHub API sources they replace.
INSERT INTO "news_sources" ("name", "type", "url", "topic_hints", "credibility", "fetch_interval_minutes", "enabled", "terms_note", "created_by")
SELECT f."name", f."type", f."url", f."hints", f."credibility", 360, true, f."terms", 'migration 0109'
FROM (VALUES
  ('Istio news', 'rss', 'https://istio.io/latest/news/feed.xml', '{kubernetes}'::text[], 0.95::real, 'istio.io content under CC BY 4.0. Summarise and link; do not republish.'),
  ('Prometheus blog', 'atom', 'https://prometheus.io/blog/feed.xml', '{devops-sre}'::text[], 0.9::real, 'prometheus.io website terms. Summaries with a link only.'),
  ('Argo project blog', 'rss', 'https://blog.argoproj.io/feed', '{kubernetes,devops-sre}'::text[], 0.85::real, 'Medium terms of service; posts are the Argo project''s. Summaries with a link only.'),
  ('langchain releases (PyPI)', 'github_releases', 'https://pypi.org/rss/project/langchain/releases.xml', '{ai-agents}'::text[], 0.9::real, 'PyPI terms of use; release metadata is the project''s own. Summaries with a link only.'),
  ('crewai releases (PyPI)', 'github_releases', 'https://pypi.org/rss/project/crewai/releases.xml', '{ai-agents}'::text[], 0.9::real, 'PyPI terms of use; release metadata is the project''s own. Summaries with a link only.'),
  ('mcp releases (PyPI)', 'github_releases', 'https://pypi.org/rss/project/mcp/releases.xml', '{ai-agents}'::text[], 0.9::real, 'PyPI terms of use; release metadata is the project''s own. Summaries with a link only.'),
  ('litellm releases (PyPI)', 'github_releases', 'https://pypi.org/rss/project/litellm/releases.xml', '{ai-engineering}'::text[], 0.9::real, 'PyPI terms of use; release metadata is the project''s own. Summaries with a link only.')
) AS f("name", "type", "url", "hints", "credibility", "terms")
WHERE EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'migration.0109.discovery_owner_choices')
  AND NOT EXISTS (SELECT 1 FROM "news_sources" AS n WHERE n."url" = f."url" AND n."deleted_at" IS NULL);--> statement-breakpoint
UPDATE "news_sources" SET "enabled" = true, "updated_at" = now()
WHERE "deleted_at" IS NULL AND NOT "enabled"
  AND EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'migration.0109.discovery_owner_choices')
  AND "url" IN ('https://istio.io/latest/news/feed.xml', 'https://prometheus.io/blog/feed.xml', 'https://blog.argoproj.io/feed',
    'https://pypi.org/rss/project/langchain/releases.xml', 'https://pypi.org/rss/project/crewai/releases.xml', 'https://pypi.org/rss/project/mcp/releases.xml', 'https://pypi.org/rss/project/litellm/releases.xml');--> statement-breakpoint
UPDATE "news_sources" SET "enabled" = false, "updated_at" = now()
WHERE "deleted_at" IS NULL AND "enabled"
  AND EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'migration.0109.discovery_owner_choices')
  AND ("url" LIKE 'https://api.github.com/repos/istio/istio/releases%' OR "url" LIKE 'https://api.github.com/repos/prometheus/prometheus/releases%'
    OR "url" LIKE 'https://api.github.com/repos/argoproj/argo-cd/releases%' OR "url" LIKE 'https://api.github.com/repos/langchain-ai/langchain/releases%'
    OR "url" LIKE 'https://api.github.com/repos/crewAIInc/crewAI/releases%' OR "url" LIKE 'https://api.github.com/repos/modelcontextprotocol/python-sdk/releases%');
