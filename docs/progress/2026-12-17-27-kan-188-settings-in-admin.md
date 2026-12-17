## KAN-188 settings in Admin settings (D-435, KAN-188, 2026-12-17)

- `src/lib/runtime-settings.ts`: groups lab-switches, lab-limits, lab-publishing, lab-github, distribution-settings,
  distribution-channels, indexing-settings, bing-webmaster, seo-intel-pauses, editorial-timeline, alertmanager.
  `src/lib/settings-areas.ts` and `sections/index.ts`: their sections; `sections/agent-slos.tsx` (new, read-only).
- `src/lib/runtime-env.ts` (new): `runtimeEnv()`; Lab, distribution, indexing, SEO intelligence, timeline and
  Alertmanager readers use it.
- `src/lib/integration-catalogue.ts` and `integration-health.ts`: LinkedIn (distribution), Bing Webmaster,
  GitHub (Lab experiment code) and Alertmanager rows with a configured / not configured state.
- Dockerfile, `.dockerignore`, `next.config.ts`: the SLO spec and evaluation thresholds are in the image.
- Tests: `tests/kan188-admin-settings.test.ts`; section lists updated in `tests/settings-area.test.tsx`,
  `tests/admin-submenus-ai.test.tsx`, `tests/integrations-directory.test.tsx`, `tests/model-choices-litellm.test.tsx`.
- No migration. Deployed by the usual pipeline on merge.
