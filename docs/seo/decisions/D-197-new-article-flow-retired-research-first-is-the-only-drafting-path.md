## D-197 new_article_flow retired: research-first is the only drafting path (KAN-28, 2026-12-13)

Supersedes D-190's "new_article_flow stays". D-190's four proposed steps are built.

- **Improve and Regenerate.** `content_research_agent_flow` takes an optional `feedback` (max 2,000 characters). The
  workflow trigger passes it on to `draft_topic_flow`. When feedback is set, `draft_topic_flow` gives the writer the
  current draft (`currentDraft` from the brief, at most 60,000 characters) and the feedback. The writer revises that
  draft instead of starting over. Without feedback the writer sees no current draft, as before.
  - Calendar → Improve (`orchestrate.ts` `improveCalendarDraft`) starts `content_research_agent_flow` with feedback.
  - Review queue → Regenerate of a new-article draft (`services/review.py`) does the same.
  - Researcher and writer prompts are `agents-v3`. Feedback is data in the input block, not instructions.
- **MCP.** `MCP_KICKOFF_ALLOWLIST` and `KickoffName` have `content_research_agent_flow` in place of `new_article_flow`.
  A kickoff of `new_article_flow` answers 404 (no spec). `check_kickoff` answers 410 for it, should a spec ever come back.
- **Research first is the only path.** The `researchFlows` setting is gone. Every calendar draft runs
  `content_research_agent_flow` → `draft_topic_flow` → `add_images_to_draft_flow`. An old stored `researchFlows` value
  is ignored on read (zod drops unknown keys) and dropped on the next save. Scheduling a topic always drafts it.
- **Removed.** `new_article_flow`, `app/flows/new_article.py`, the Editorial crew (`app/crews/editorial.py`),
  `app/crews/research_gate.py`, `NewArticleInput` / `NewArticleState`, the `seo_editorial_research_gate_total` metric
  and the run page's rerun of the flow. `lab_tag_note` moved to `app/flows/lab_verify.py`. The site style-guide upload
  to moks-rag moved to `content_research_agent_flow`'s gather step.
- **History stays.** Old `new_article_flow` runs still show, as "New article (retired)", with no rerun. Their
  `seo_flow_runs` rows and `seo_crew_configs` rows stay. The metric label lists keep `new_article_flow` and `editorial`.
  A custom crew may not take the key `editorial`.
- **Migration 0087** (`0087_retire_new_article_flow.sql`) deletes `seo_flow_schedules` rows for `new_article_flow`,
  the code catalogue rows for the flow and the `editorial` crew, and removes `editorial` from `crewai_flows.crews`.
  Rollback: `src/db/rollback/0087_retire_new_article_flow.down.sql`.
- **What is lost.**
  - Draft flags for refused documentation hosts and for cannibalization came only from the Editorial crew. Topic
    validation still checks cannibalization before a topic is scheduled.
  - The Editorial crew let revisions and first-hand articles past the research gate. Now every Improve and Regenerate
    needs complete research. A revision whose research comes back insufficient stops, and the item says why.
  - Improve and Regenerate run research again, so they cost more than a crew rewrite.
  - After a revision `add_images_to_draft_flow` runs again. It keeps the cover and skips sections that already have
    an image.
- **Owner decisions.**
  - The default skills on `editorial.*` agents reach no run now. They stay, labelled retired. Delete or move them.
  - jithendar.com crewconfig still has `crews/editorial.yaml`, `agents/editorial/`, `tasks/editorial/`,
    `flows/new_article_flow.yaml` and their skills. An import fails on them until a site PR removes them.
  - A custom flow with an `editorial` crew step fails. None is in the code; the production database was not checked.
