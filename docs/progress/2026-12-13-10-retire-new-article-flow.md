## Retire new_article_flow (D-197, KAN-28, 2026-12-13)

- Built D-190's four proposed steps. Improve and the review queue's Regenerate now start `content_research_agent_flow`
  with `feedback`; `draft_topic_flow` revises the current draft. MCP kicks off `content_research_agent_flow`. The
  `researchFlows` setting is gone; an old stored value is ignored.
- Removed `new_article_flow`, the Editorial crew, the research gate and `NewArticleInput`. Old runs show as
  "New article (retired)" with no rerun.
- Migration 0087 deletes the flow's schedules and the code catalogue rows of the flow and the `editorial` crew. Run
  history and crew configs stay.
- Tests: agent `test_flows` (removed names stay removed), `test_research_drafting` (feedback, current draft, review
  regenerate), `test_moks_rag` (style guide in research); web flows, research policy, topic flows and orchestrate tests.
- Follow-ups for the owner: jithendar.com crewconfig still holds the editorial crew and `new_article_flow`; the
  `editorial.*` default skills reach no run.
