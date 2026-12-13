## moks-rag's models in Settings → ML & retrieval (2026-12-01, owner request, D-118)

- **What changed.** A **moks-rag models** card under the SEO models' card (`src/components/seo/RagMlCard.tsx`,
  `src/lib/rag/ml.ts`): each of moks-rag's models per collection with what it uses and why, its override, the latest
  training runs and Run training now. Routes `src/app/api/admin/rag/models/[kind]/route.ts` (PUT) and
  `src/app/api/admin/rag/models/run/route.ts` (POST), audit `rag.ml.*`. The rag client gains `mlModels`,
  `setMlOverride`, `requestMlRun` (GET and PUT). Shared with the SEO card: `MlModelRows`; `ModelOverride` takes an
  endpoint and a collection. `seoRoute` takes `auditPrefix`.
- **Files.** The above, `src/lib/rag/client.ts`, `src/lib/rag/sync.ts` (`currentRagConfig`),
  `src/lib/seo-intel/http.ts`, `src/components/seo/MlSettingsCard.tsx`, `src/components/seo/ModelOverride.tsx`,
  the ML section, `src/lib/user-guide.ts`, `docs/RAG.md` "Models", `docs/settings/admin-ui.md`, D-118,
  `tests/rag-ml.test.tsx`.
- **Manual step.** rag-api must give this site's token `"ml"`: moks-rag's phase 5 PR does
  (`deploy/k8s/rag-api/rag-api.yaml`). Until it is deployed the card says the token lacks it.
- **Verified locally** (2026-12-01, Node 26, `npm run site -- --copy` as CI does): `eslint .` 0 errors (the same 6
  warnings as master, none in these files); `npm run typecheck` passes; `vitest run` 152 files, 1,669 passed, 1
  skipped (`tests/rag-ml.test.tsx` 5 new); `npm run build` succeeds (its one warning, request-log.ts's `process.on`
  in the Edge runtime, is on master too). Not tried against a live rag-api.
- **Open.** The card shows only while the SEO agent is set up (the ML & retrieval section's condition).
