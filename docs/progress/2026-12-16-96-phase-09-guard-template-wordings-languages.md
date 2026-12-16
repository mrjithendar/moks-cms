## Phase 09 fix: the fake-evidence guard no longer trusts the cover template's words, and reads more wordings and languages (D-348, 2026-12-16)

- **Why.** The Phase 15 review (`docs/engineering/production-readiness-report.md`) found that #632 only partly closed
  the guard finding. A prompt that started like the site's own cover template skipped the check, because the
  exemption was decided by matching the text. Other wordings ("screengrab", "print screen", a written-out
  `kubectl get pods`, "a line chart of p99 latency") and requests in other languages also got through.
- **What changed.**
  - Only prompts the server builds itself skip the check. `createJob` now takes `JobDeps.sitePrompt`, set only by the
    server callers that write the cover or illustration prompt (the editorial item route, the SEO handoff, draft
    images, the pipeline and the image helper); it is never read from the request body. Text that looks like the
    template is checked like any other prompt.
  - The guard also refuses screengrabs, print screens, snapshots of a terminal or console, written-out commands
    (kubectl, docker, helm, terraform and the like with a subcommand or flag; htop, nvidia-smi, neofetch) and a chart
    or graph of a measure (latency, CPU, memory, p99, error rate and the like) within 60 characters.
  - The same screenshot, surface and output words are read in Spanish, Portuguese, French, German, Italian, Polish,
    Russian, Hindi, Chinese, Japanese and Korean. Latin accents are removed first, so "écran" matches "ecran".
  - Ideas still pass in every language, such as "一只猫坐在屏幕前" (a cat in front of a screen) or the Docker whale.
- **Files.** `src/lib/media-gen/evidence.ts`, `src/lib/media-gen/jobs.ts`, the five server callers named above,
  `tests/content-aware-visuals.test.ts` (four new tests), `tests/editorial-research-drafting.test.ts` (a typed
  template-like prompt and three other bypasses refused by `createJob`), `tests/image-plans.test.ts` (server-built
  prompts pass the flag), `docs/MEDIA_GENERATION.md`, `docs/seo/decisions/D-348-content-aware-visuals.md`.
- **Checks.** The new wording and language tests fail on the #632 guard (2 failed, 17 passed) and pass with the change
  (19 of 19). Typecheck and eslint on the changed files pass. Full suite: 288 files passed, 3374 tests passed, 1 skipped, 0 failed.
- **Known limits.** The lists are fixed words, so a language or phrasing outside them can still get through; the guard
  is a first check, not proof. No migration, no new setting, no LiteLLM call. Rollback is a revert of the PR.
