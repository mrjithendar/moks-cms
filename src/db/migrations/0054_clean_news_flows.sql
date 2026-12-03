-- Remove retired legacy news flows and their schedules (news now flows through Editorial Calendar → new_article_flow + image_generation_flow).
-- Rollback: src/db/rollback/0054_clean_news_flows.down.sql (manual).
DELETE FROM "seo_flow_schedules" WHERE "flow_name" IN ('news_dispatch_flow', 'news_style_review_flow', 'news_train_flow');--> statement-breakpoint
DELETE FROM "crewai_flows" WHERE "flow_name" IN ('news_dispatch_flow', 'news_style_review_flow', 'news_train_flow', 'news_draft_flow', 'news_image_flow', 'news_playground_flow');
