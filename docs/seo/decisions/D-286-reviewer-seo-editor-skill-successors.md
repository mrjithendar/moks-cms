## D-286 Skills for the retired reviewer and SEO editor go to the Quality Reviewer and SEO Strategist (KAN-135, 2026-12-14)

- **Context.** D-284 gave the retired Editorial crew's researcher and writer successors (`SUCCESSORS` in
  `seo-agent/app/crews/skills.py`). `editorial.reviewer` and `editorial.seo_editor` had none, so the shipped defaults
  that name them (`technical-fact-check`, `search-metadata`, the SEO editor half of `search-cluster-coverage`) reached
  no editorial run.
- **Owner decision (2026-12-14).** Extend the map:
  - `editorial_intelligence.quality_reviewer` (Editorial Quality Reviewer, `editorial_quality_flow`) ← `editorial.reviewer`
  - `editorial_intelligence.seo_strategist` (SEO Strategist, `seo_strategist_flow`) ← `editorial.seo_editor`
- **Effect.** A skill that names the retired agent, or `editorial.*`, applies to its successor. Untagged skills reach
  every run: `technical-fact-check` now reaches the Quality Reviewer and `search-metadata` the SEO Strategist. Tags
  still decide tagged skills: these runs carry only `task:quality-review` / `task:seo`, so `search-cluster-coverage`
  (`source:ml`, `queries:many`) reaches the SEO Strategist only on a run with one of those tags; it reaches the Content
  Writer through D-284. `editorial.*` skills also reach both agents.
- **Not changed.** No skill is retagged or moved; the web app still lists the retired agents so stored skills stay
  valid. The skill registry (D-177) is unaffected.
