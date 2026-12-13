-- D-188: an editorial calendar row's stored status follows its pipeline_state. Before it, a failed or re-checked item kept
-- the status a writer had set earlier: "drafting" on generation_failed / research_failed, "in_review" on validation_failed.
-- Only rows whose status contradicts their state change, with the rules of lib/editorial/calendar-status.ts
-- (STATUS_RULES; tests/editorial-status-sync.test.ts checks this file against them). "published" and "dropped" are never
-- touched, and "drafting" / "in_review" are only set on a row that has a post.
UPDATE "seo_editorial_calendar" c SET "status" = CASE c."pipeline_state"
    WHEN 'article_research' THEN 'drafting'
    WHEN 'research_failed' THEN 'approved'
    WHEN 'generation_failed' THEN 'approved'
    WHEN 'validation_failed' THEN 'drafting'
    ELSE 'in_review' END,
  "updated_at" = now()
  WHERE (c."pipeline_state" = 'article_research' AND c."status" IN ('suggested', 'approved', 'in_review') AND c."post_id" IS NOT NULL)
    OR (c."pipeline_state" IN ('research_failed', 'generation_failed') AND c."status" = 'drafting')
    OR (c."pipeline_state" IN ('article_drafted', 'images_generated', 'image_generation_failed', 'ready_for_review', 'content_validated', 'scheduled', 'publish_failed')
      AND c."status" IN ('suggested', 'approved', 'drafting') AND c."post_id" IS NOT NULL)
    OR (c."pipeline_state" = 'validation_failed' AND c."status" IN ('suggested', 'approved', 'in_review') AND c."post_id" IS NOT NULL);
