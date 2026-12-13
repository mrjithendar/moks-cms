## Technical diagrams as draw.io files (D-209, KAN-44, 2026-12-13)

- **What changed.** A calendar draft's technical diagram is now a draw.io file the Visual crew's new diagram writer
  writes (owner's option B). The web app validates it (structure, safety, the drawn subset, labels from the article),
  stores the canonical `.drawio` as a private media document next to the PNG it draws from it (next/og, no Electron),
  and records `diagram_source.format = "drawio"`. A refused file falls back to the infographic spec with a note and a
  draft flag. The review page gets Download .drawio, Open in diagrams.net and Upload edited .drawio. The Visual
  Auditor gets the diagram in words for draw.io renders; technical-diagram-review is 1.1.0.
- **Files.** Web: `src/lib/diagrams/{drawio.ts,render.tsx,service.ts}` (new), `src/lib/infographics/jobs.ts`,
  `src/lib/media-gen/callbacks.ts`, `src/lib/editorial/draft-images.ts`, `src/lib/editorial/quality/{facts,checks,callbacks}.ts`,
  `src/app/api/admin/editorial/diagrams/[id]/route.ts` (new), `src/components/editorial/DraftDiagrams.tsx` (new),
  `src/app/admin/(growth)/review/[draftId]/page.tsx`, `src/components/editorial/DraftImagesCard.tsx`,
  `src/lib/user-guide.ts`, `docs/MEDIA_GENERATION.md`, `docs/seo/SKILLS.md`. Agent: `seo-agent/app/crews/visual.py`,
  `seo-agent/app/flows/media.py`, `seo-agent/app/flows/quality.py`, the skill and its lock, `skill_assignments.yaml`.
  Tests: `tests/drawio.test.ts` (new), `tests/editorial-research-drafting.test.ts`, `seo-agent/tests/test_media_flow.py`,
  `seo-agent/tests/test_quality_flows.py`, `seo-agent/tests/test_skill_registry.py`, `seo-agent/tests/test_agent_admin.py`.
- **Open.** The Visual crew's defaults changed (a new agent and task, prompt version v6): jithendar.com's
  `crewconfig/` needs the visual crew regenerated (or Write to Git) after release. `public/guide/seo-agent-flows.drawio.svg`
  is not re-exported here. "Open in diagrams.net" is not tested against diagrams.net itself (no browser test).
