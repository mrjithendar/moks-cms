-- D-197 (docs/seo/decisions/D-197-new-article-flow-retired-research-first-is-the-only-drafting-path.md): new_article_flow
-- and the Editorial crew are gone from the SEO agent. Every calendar draft, Improve and Regenerate runs
-- content_research_agent_flow, then draft_topic_flow. This removes their catalogue rows and any schedule of the flow,
-- which the agent would now refuse. Run history (seo_flow_runs) and the crew's stored prompt versions
-- (seo_crew_configs) stay: old runs still open as history (src/lib/crewai/flows.ts RETIRED_FLOWS).
DELETE FROM "seo_flow_schedules" WHERE "flow_name" = 'new_article_flow';--> statement-breakpoint
DELETE FROM "crewai_flows" WHERE "definition" = 'code' AND "flow_name" = 'new_article_flow';--> statement-breakpoint
UPDATE "crewai_flows" SET "crews" = array_remove("crews", 'editorial') WHERE 'editorial' = ANY("crews");--> statement-breakpoint
DELETE FROM "crewai_crews" WHERE "definition" = 'code' AND "key" = 'editorial';
