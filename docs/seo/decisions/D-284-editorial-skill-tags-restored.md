## D-284 Editorial skill tags restored on the drafting flows (KAN-123, 2026-12-14)

- **Context.** Since #379 (D-197) no flow sent the editorial skill tags `intent:<…>`, `source:<…>`, `queries:many` and
  `revise`: `editorial_tags` went with the Editorial crew. The drafting flows sent only `task:` tags, so skills tagged
  with these never applied. The shipped defaults that use them (`how-to-article`, `explainer-article`,
  `troubleshooting-article`, `comparison-article`, `search-cluster-coverage`, `reader-question-answer`,
  `engagement-follow-up`) also name the retired `editorial.*` agents, which no run has.
- **Owner decision (2026-12-14).** The flows send these tags again so existing skills work. No skill is retagged or
  dropped.
- **Tags.** `app/crews/skills.py` `editorial_tags(brief, revise=…)`, sent by `content_research_agent_flow` (researcher)
  and `draft_topic_flow` (writer and gap check) after their `task:` tags (`run_tags`):
  - `intent:<…>`: the brief's intent, as before D-197 (the web app fills in the ML intent model's for an item without
    one; `informational` also adds `intent:explainer` or `intent:how-to`).
  - `source:<…>`: the item's source by the Calendar's rule (`sourceOf`, D-283). `calendarBrief` now sends it as
    `calendarSource`. The brief's own `ask` or `promotion` (both `ai` by that rule) is sent as well, so skills tagged
    `source:ask` still apply. A web app without `calendarSource` falls back to the brief's source.
  - `queries:many`: 3 or more supporting queries, the threshold `editorial_tags` had before D-197 (`MANY_QUERIES`).
  - `revise`: the run has a person's feedback, which Improve and the review queue's Regenerate always send.
- **Successor agents.** A skill that names `editorial.researcher` or `editorial.writer` (or `editorial.*`) applies to
  `editorial_intelligence.researcher` / `editorial_intelligence.writer` (`SUCCESSORS`), so the defaults reach the
  agents that do that job now. This also brings back the untagged `technical-research` default for the researcher.
  `editorial.reviewer` and `editorial.seo_editor` have no successor in these flows: `technical-fact-check` and
  `search-metadata` still reach only their other agents.
- **Not changed.** The skill registry (D-177) still narrows only by `task:` tags; the new tags do not affect it.
