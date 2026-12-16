## No invented verification artefacts in generated images (D-381, KAN-179, 2026-12-16)

- **What changed.** Image prompts that ask a model for a CI or coverage badge, a test count, a coverage figure, a
  build state on a page, a benchmark, an uptime or latency figure on a panel, or a verification report are refused
  with a reason that says where a real figure comes from. Site-built prompts are checked on their article words. The
  draft image planner skips a refused image with a note. The agent's Visual crew rewrites or refuses such a prompt,
  and every prompt is checked again right before the image call. Refusals are counted by rule.
- **Files.** `src/lib/media-gen/evidence.ts`, `src/lib/media-gen/simple.ts`, `src/lib/media-gen/jobs.ts`,
  `src/lib/metrics.ts`, `src/lib/editorial/draft-images.ts`, `src/lib/user-guide.ts`,
  `seo-agent/app/fake_evidence.py`, `seo-agent/app/crews/visual.py`, `seo-agent/app/flows/media.py`,
  `seo-agent/app/metrics.py`, `tests/fixtures/fake-evidence.json`, `tests/content-aware-visuals.test.ts`,
  `tests/editorial-research-drafting.test.ts`, `seo-agent/tests/test_fake_evidence.py`, `docs/MEDIA_GENERATION.md`,
  `docs/engineering/enterprise-hardening-progress.md`, D-381.
- **Commands.** Before the change, Test 6 was not refused on master, and the new tests fail without the source
  changes (vitest: "fakeEvidence is not a function"; pytest: the module is missing). After it:
  `npx vitest run tests/content-aware-visuals.test.ts tests/editorial-research-drafting.test.ts tests/image-plans.test.ts`
  146 passed; the whole suite `npx vitest run` first gave one failure (the section prompt went over its
  800-character budget), fixed by the shorter clause; on the rebased branch: 298 files passed, 1 skipped, 3,573
  tests passed, 1 skipped. CI on PR #672 green (tests 4 of 4, seo-agent, hygiene, website and crew images built).
  `npm run build` not run locally; CI's website image build covers it.
  `seo-agent`: `uv run ruff check app tests` clean, `uv run mypy app` clean (184 files), `uv run pytest -q` 2,023
  passed, 28 skipped; `tests/test_fake_evidence.py` 68 passed. `npm run lint` 0 errors (10 warnings in files this
  change does not touch), `npm run typecheck` clean.
- **Open.** A code-rendered badge from a verified CI record is not built (no CI-run record store exists).
- **Manual steps.** None. No migration, no setting. Rollback: revert the pull request.
