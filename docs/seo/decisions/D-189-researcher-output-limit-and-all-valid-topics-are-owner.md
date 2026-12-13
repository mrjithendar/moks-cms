## D-189 Researcher output limit and "all valid topics" are owner settings (2026-12-13)

- **Problem.** On live, 5 of 7 drafting items failed in content_research_agent_flow with "researcher truncated: output
  cut off at max_tokens=8192": the Editorial Researcher's limit was fixed in code (`max_tokens=8192` on the agent in
  `seo-agent/app/agents/catalogue.py`) and nothing told it how long its brief could be. Separately, schedule_topic_flow
  schedules at most five topics a run (`MAX_SCHEDULED_PER_RUN`), and the owner's plan is that it "takes all the valid
  topics and schedules them".
- **Researcher output limit.** Research checks gains **Researcher output limit (tokens)**
  (`editorial_research.researcherMaxTokens`, an integer 256–64,000, the range crewconfig allows an agent's
  `max_tokens`). Default 8,192, the limit the agent always had, so nothing changes until the owner changes it; an
  install saved before this decision reads 8,192. The calendar brief carries it as `researchRules.researcherMaxTokens`;
  content_research_agent_flow runs the researcher as a variant of the catalogue agent with that `max_tokens` (an
  invalid or missing value: the catalogue's). The settings schema moved to `src/lib/editorial/research-policy.ts` (no
  server dependencies) so the form can use the range.
- **A bounded brief.** The researcher's task gets a length rule: the limit in tokens, that an answer cut off at it fails
  the research, short evidence, no fact repeated as a finding, and fewer well-sourced items when space runs short, plus
  what a stored brief keeps of each list (`BRIEF_LIMITS`: 80 facts, 60 sources, 60 findings, 20 conflicts, 30 open
  questions, 30 headings, 20 internal links). Those were already `brief_body`'s caps; they are named constants now, not
  new numbers. Prompt version `agents-v2+length`.
- **Truncation still fails.** A truncated answer is never stored in part: the brief is stored `failed` with no claims,
  and the item shows "The research did not finish: researcher truncated: … (the researcher output limit is N tokens:
  raise it in Editorial calendar → Settings → Research checks)". Only this flow's researcher uses the setting; the
  Editorial crew's researcher in new_article_flow keeps crewconfig's `max_tokens`.
- **All valid topics.** Topic ranking → Scheduling gains **All valid topics**: `editorial_ranking.selection.maxPerRun =
  "all"` (beside 1–5 and empty = five; a saved number, like the live 1, is kept as it is). The candidates callback
  serves `maxPerRun: "all"`, `topic_ranking.select()` then takes every allowed valid topic best first, and the flow
  commits them five at a time (the commit callback's per-request cap is unchanged; the ranking goes with the first
  request). Only the per-run cap goes: publishing times, per day, per week, minimum gap, the preparation lead and
  spread categories still decide slots, so "all" means all that fit in the next 90 days (of the newest 500 valid topics
  a run reads); the rest are released and stay valid. With Research first on, each scheduled topic is researched and
  drafted at once. Ranking weights are unchanged.
- **No migration.** Both are JSON settings read with defaults.
