## D-326 Improve on an item with no written draft starts a fresh research run (KAN-141, owner 2026-12-15)

- **Why.** On KWOK (run 17eb20bb, 2026-12-14) Improve on an item whose research had failed ran
  content_research_agent_flow as a revision ("revises the current draft"). There was no draft, and the researcher gave
  up with 0 tool calls.
- **What.** `improveCalendarDraft` (web button and MCP `improve_calendar_item`, D-285) first looks at the item's post.
  With no written draft (no post, an empty body, or only the generated outline: the rule `calendarBrief` uses for
  `currentDraft`) it starts a fresh run: the post is created if missing, the request is saved with the review comments
  as before, and the request plus the last comments go as the flow's new `notes` input (`NO_DRAFT_NOTES` head), never as
  `feedback`. seo-agent's `ContentResearchInput.notes` (at most 2,000 characters) leads the brief's notes for the
  researcher; no `revise` tag, no current draft for the writer. A written draft still gets the D-197 revision.
