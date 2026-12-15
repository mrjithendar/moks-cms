## Phase 09: content-aware visuals (D-348, 2026-12-15)

- **What changed.** Visuals are planned per section from its content (a diagram for system parts, figures, dates or
  steps; an illustration for a long mechanism; none for framing sections or opinion), with the reason kept. Prompts for
  fake screenshots, terminal output, logs or dashboards are refused. Diagrams keep a Mermaid source next to the
  .drawio file. Illustrations and diagrams already used in another article are not put in the draft, and images the
  reviewer accepted none of are held (G-QC-3); both flag the draft. Regenerate one visual from the review page (history
  kept, one job at a time, not on an approved draft). Stale jobs never overwrite a newer request, and a person's image
  is kept. Each draft image records provenance, AI disclosure, cost, attempts and duration; review images carry width
  and height.
- **Not new.** LiteLLM jobs, the Visual crew, the draft image plan and placement, draw.io diagrams, alt text from the
  image, the AI label and Lab captures existed before (see D-348 "Already in place").
- **Files.** `src/lib/editorial/{visual-need,images,draft-images}.ts`, `src/lib/media-gen/{evidence,fingerprint,jobs,simple}.ts`,
  `src/lib/diagrams/mermaid.ts`, `src/app/api/admin/editorial/images/[id]/regenerate/route.ts`,
  `src/components/editorial/DraftDiagrams.tsx`, `src/app/admin/(growth)/review/[draftId]/page.tsx`,
  `src/lib/user-guide.ts`, `docs/MEDIA_GENERATION.md`, `docs/seo/decisions/D-348-content-aware-visuals.md`, tests
  `tests/content-aware-visuals.test.ts` (new), `tests/editorial-research-drafting.test.ts`,
  `tests/editorial-images.test.ts`, `tests/editorial-git-import.test.ts`.
- **Commands and results.** `npm run typecheck`: pass. `eslint` on the changed folders: no problems.
  `node scripts/check-doc-ids.mjs`: OK. `npx vitest run` (full suite): 3159 passed, 1 skipped, 2 failed in
  `tests/editorial-git-import.test.ts`; those two fixtures had one-sentence sections that now (by design) get no
  illustration, so they were given a section long enough to explain a mechanism, and the file then passed 19 of 19. After rebasing on master (Phase 03), the full suite
  passed: 268 files, 3178 tests, 1 skipped, 0 failed.
  New tests: 12 pure (`content-aware-visuals.test.ts`), 10 on PGlite (regenerate, concurrent regenerate, superseded
  job, provider failure then retry, a person's cover kept, reviewer hold, duplicate across articles, cost and duration,
  approved draft refused, fake-evidence prompt refused). `npm run build`: pass.
- **No migration, no seo-agent change, no LiteLLM call made** (no image was generated for this work; budget untouched).
- **Open.** Near-duplicate checks read the newest 5000 draft images and skip SVG; Mermaid only for draw.io diagrams and
  architecture specs; the prompt guard reads English.
