## Reviewer and SEO editor skills reach the editorial crew again (D-286, KAN-135, 2026-12-14)

- `seo-agent/app/crews/skills.py`: `SUCCESSORS` maps `editorial_intelligence.quality_reviewer` ← `editorial.reviewer`
  and `editorial_intelligence.seo_strategist` ← `editorial.seo_editor`; module docstring updated.
- `src/lib/seo-agent/skills.ts`: the retired Editorial crew's label names all four successors.
- `docs/seo/CREWS.md`: tag table row for the Quality Reviewer and SEO Strategist runs.
- Tests: `seo-agent/tests/test_skills.py` (successors of all four retired agents; the shipped `technical-fact-check`,
  `search-metadata` and `search-cluster-coverage` defaults reach the Quality Reviewer / SEO Strategist).
