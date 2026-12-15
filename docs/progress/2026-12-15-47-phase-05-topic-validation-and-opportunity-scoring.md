## Phase 05: topic validation outcomes and explainable opportunity scoring (D-343, 2026-12-15)

What changed:

- Every validated topic has one of seven outcomes, a topic record, a seven-factor opportunity score whose factors say
  measured, judged or no data (no data is left out, never scored 0), and twelve validation checks; all shown in the
  Calendar record's details.
- Weights are editable in Editorial Settings → Topic ranking (defaults 20/20/20/15/10/10/5).
- Valid near-duplicates of older open topics are merged into them; topics with too few trustworthy sources are held
  for review; emerging topics are not rejected for missing search history.
- Reject and Add anyway require a reason, kept on the topic with the previous decision and in the audit log.
- Editorial Strategist (`agents-v2`) adds four judgements, a search intent and a suggested category.

Files: `src/lib/editorial/{opportunity.ts (new),ranking-policy.ts,ranking.ts,validation.ts,topic-flows.ts,topic-lifecycle.ts}`,
`src/app/api/admin/editorial/topics/[id]/route.ts`, `src/app/api/admin/editorial/topics/bulk/route.ts`,
`src/components/editorial/{TopicAssessment.tsx (new),TopicItem.tsx,TopicRowActions.tsx,TopicRankingCard.tsx}`,
`src/lib/{user-guide,user-guide-settings}.ts`, `seo-agent/app/agents/{schemas,catalogue}.py`,
`seo-agent/app/flows/validate_calendar_topic.py`, tests `tests/editorial-opportunity.test.ts` (new),
`seo-agent/tests/test_validate_calendar_topic.py`.

Commands and results: see the pull request (lint, typecheck, vitest, build, ruff, mypy, pytest).

Open issues: the weights could not be fitted to outcomes (no published topic has 28 days of Search Console data yet);
repeat the evaluation after that window. Schedule ranking still uses `weights-v1` until Phase 06.

Manual steps: none. No migration, no setting changed.
