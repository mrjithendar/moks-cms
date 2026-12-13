## Topic discovery, validation and scheduling: three flows (D-178, 2026-12-06)

- **Why.** Owner brief "Phase 5" and the owner's note (find → validate → schedule, delete unused flows). Owner answers:
  discovery literally every minute; replace and delete the old three flows; DataForSEO by seed list (off when empty);
  open after Phases 2–4.
- **What changed.**
  - seo-agent: `app/flows/find_content_topics.py` (was editorial_discovery.py: per-source due check, failure isolation,
    DataForSEO step, normalisation), `app/flows/validate_calendar_topic.py` (claim → context → Editorial Strategist →
    decide → store), `app/flows/schedule_topic.py` (load → rank → commit), `app/topic_ranking.py` (pure ranking),
    `app/workflows/catalogue.py` (the three definitions and the two event triggers), `app/webapp.py` (new callbacks),
    `app/runs.py` (outputs `calendar_ids`, `topic_ids`), `app/metrics.py` (flows, `seo_editorial_discovery_source_total`).
    Deleted: `editorial_selection.py`, `topic_validation.py`, `topic_planning.py`, `crews/planning.py`,
    `crews/topic_validation.py`.
  - Web: `src/lib/editorial/topic-flows.ts` (validation claim/result, schedule candidates/commit, vouch),
    `discovery.ts` (plan with source state, idempotent candidates, finish with source outcomes, DataForSEO callback),
    `discovery-policy.ts` (seeds, intervals), `ranking-policy.ts`/`ranking.ts` (fixed weights; settings trimmed),
    `validation.ts` (gate helpers only), `feedback.ts` (six factors), `pipeline.ts` (`calendarTaken` slots),
    `seo-intel/dataforseo.ts` (keyword ideas, spend counted), `seo-intel/calendar.ts` (insert in a transaction),
    `metrics.ts` (`moks_editorial_topics_open`), internal-server routes, admin routes (`validation/run`, topic actions
    validate/schedule; `ranking/score` deleted), Topics view tabs, Topic discovery / ranking / validation settings,
    automation overview, flow catalogue, skills (two crews out), user guide and settings rows.
  - Migration `0075_editorial_topic_flows.sql` (+ rollback): statuses, validation and claim columns,
    `seo_topic_source_items`, `seo_discovery_sources`, the `find-content-topics` schedule (`* * * * *`), old schedules,
    catalogue rows, crews and two built-in skills removed.
  - Docs: `docs/seo/EDITORIAL_AUTOMATION.md` (Topic flows), `docs/seo/FLOWS.md`, DECISIONS D-178.
- **Commands run.** See the PR body for the final numbers.
- **Open issues.** news_job_flow still posts news topics to the calendar without validation (Phase 1 D-9). Scheduled
  entries are drafted only at the preparation lead (editorialTick) or by a person until Phase 6's drafting flow. The
  every-minute schedule starts one pod a minute while discovery is on.
- **Manual steps.** After deploy: set Topic discovery → Rate limits (DataForSEO only runs with seeds and an interval);
  check the `find-content-topics` schedule in AI & automation → Schedules (enabled by the migration); the old topics
  are validated again by the new flow (LLM cost per topic). Reindex not needed.
