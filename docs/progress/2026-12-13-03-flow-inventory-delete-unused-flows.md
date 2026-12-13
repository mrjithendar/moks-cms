## Flow inventory: delete unused flows (D-190, 2026-12-13, owner plan)

- Inventory of every agent flow (SPECS) against what starts it: schedules seeded by migrations, workflow event
  triggers, web `kickoff` call sites, admin buttons, MCP. Table in `docs/seo/FLOWS.md` (Flow inventory) and D-190.
- **No flow removed**: each has a live starter. `new_article_flow` is kept because Improve, the review queue's
  Regenerate, MCP and the researchFlows=false fallback still start it; D-190 proposes the four steps to retire it.
  No migration (0087 not used).
- Dead code of flows removed earlier: agent `news/desk.py` `style_review` and the stores' `edited_articles`
  (`news_style_review_flow`), the console's `cron`/`news` rerun kinds (`news_dispatch_flow`, per-story news runs), a
  stale docstring in `news/dispatch.py`. Names kept for old run history are untouched (BACKGROUND_FLOWS, runlog words).
- FLOWS.md also corrected: Generate draft runs the research chain when Research first is on, not `new_article_flow`.
- Found, not changed: the news store's `prune` has had no caller since 0054; `draft_story` in `news/desk.py` is only
  reached by tests and the News crew's test replay; the profiles page's style-review button gets a 410.
