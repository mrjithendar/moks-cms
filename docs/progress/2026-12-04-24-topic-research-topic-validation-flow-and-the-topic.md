## Topic research: topic_validation_flow and the Topic validation crew (D-162, 2026-12-04)

- **Why.** The owner asked for a flow that researches a topic before it is added to the calendar, so only valid ones
  get there. PR 2 of the topic validation plan (D-161 was the cheap checks).
- **What changed.**
  - Agent: `topic_validation_flow` (load → context → review → report → plan) and the Topic validation crew (one
    reviewer, read-only tools, one topic per run). Rules in `decide`: held when the review did not finish (never let
    through), rejected on a false premise or too few sources, routed when an existing article should answer it.
  - Selection hands its selected topics to it when "Research each topic before it is planned" is on, and plans nothing
    itself; plan and calendar code moved to `app/flows/topic_planning.py` for both flows.
  - moks-rag: optional `RAG_REPOS_COLLECTION` (empty = off), query-only, for the author's repositories.
  - Web: setting `editorial_validation.research`; callbacks `/editorial/validation/topics` and `/result`; Topics →
    Check and "What the research checked"; facts and caveats go into the calendar entry's notes.
- **Files.** `seo-agent/app/flows/topic_validation.py`, `seo-agent/app/flows/topic_planning.py`,
  `seo-agent/app/crews/topic_validation.py` (new), `seo-agent/app/flows/editorial_selection.py`,
  `seo-agent/app/flows/__init__.py`, `seo-agent/app/crews/config.py`, `seo-agent/app/moks_rag.py`,
  `seo-agent/app/config.py`, `seo-agent/app/main.py`, `seo-agent/app/flows/base.py`, `seo-agent/app/webapp.py`,
  `seo-agent/app/metrics.py`, `src/lib/editorial/validation.ts`, `src/lib/editorial/ranking.ts`,
  `src/lib/editorial/discovery.ts`, `src/lib/seo-agent/internal-server.ts`, `src/lib/seo-agent/skills.ts`,
  `src/lib/seo-agent/client.ts`, `src/lib/crewai/flows.ts`, `src/app/api/admin/editorial/topics/[id]/route.ts`,
  `src/app/admin/(growth)/calendar/topics/page.tsx`, `src/components/editorial/TopicValidationCard.tsx`,
  `src/lib/user-guide*.ts`, tests, docs.
- **Manual steps.** After release: Settings → Editorial calendar → Topic validation → tick "Research each topic before
  it is planned". For repository facts: moks-rag's rag-api access policy must let `moks-seo-agent` read
  `github_repos`, then set `RAG_REPOS_COLLECTION=github_repos` on the seo-agent (restart). Configuration → Write to Git
  adds the new crew to crewconfig.
