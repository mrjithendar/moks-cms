## D-381 No invented verification artefacts in generated images, checked in the web app and the agent (KAN-179, 2026-12-16)

- **Why.** Factual regression Test 6 (enterprise hardening review of master a667c69): the image prompt "Show a green
  CI badge saying 100% of 42 tests passed." was not refused. The existing guard (Phase 09, D-148 and later) looked
  for screenshots, terminals, logs, dashboards and metric charts only, so a badge, a test count, a coverage figure or
  a build state reached the image model, which would draw a result nobody ran. Prompts the site builds itself were
  skipped entirely (`JobDeps.sitePrompt`), so a title edited to "Screenshot of output: all 42 tests pass" produced a
  cover. The Visual crew writes its own prompt after the web app's check and had no check of its own.
- **Decision.** A deterministic classifier (regular expressions on folded text, no model) with named rules:
  `screenshot`, `command`, `surface_output`, `chart` (the old checks) and `artefact_badge`, `artefact_tests`,
  `artefact_coverage`, `artefact_status`, `artefact_benchmark`, `artefact_metric`, `artefact_verification`. The
  artefact rules run first and a style word ("stylized", "abstract") never exempts them; ideas with no figure or
  output in them pass ("developer celebrating a passing build", a CI pipeline flow diagram, a police badge, a shield
  as a metaphor).
  - Web app: `src/lib/media-gen/evidence.ts` `fakeEvidence` returns `{rule, shown, reason}`;
    `fakeEvidenceRequest` keeps its old signature. The reason is actionable: it names what was asked for and says the
    figure must come from a real run (the Lab's Record now, a terminal capture, or a link to the CI run).
  - Site-built prompts are now checked on their article words only (`simple.ts` `siteTemplateWords` removes the
    template's fixed sentences; `fakeEvidenceInArticleWords` applies the artefact rules and a screenshot near
    output). Commands, dashboards and charts named by an article stay allowed there, because the template itself
    tells the model to leave them out.
  - `jobs.ts` throws `FakeEvidenceError` (400, with the rule), counts
    `moks_media_fake_evidence_refusals_total{rule,source}` and logs the refusal with at most 200 characters of the
    prompt. `draft-images.ts` catches it: the planned image is marked failed with the note "Skipped: …" and
    `generation.evidenceRefused`, and no job is created; a retry re-checks, so a fixed title is requested.
  - Agent: `seo-agent/app/fake_evidence.py` is a port with the same rules. A crew prompt that asks for evidence is a
    `prompt_problems` entry, so it goes back to the prompt writer once (never the cut-only path); if the rewrite still
    asks, `VisualCrew.plan` returns no prompt with the reason. `MediaFlow._produce` checks every prompt again right
    before the image call (the trailing "Avoid: …" clause is left out of the check; a site prompt sent as written is
    checked on its article words). Counter `seo_visual_fake_evidence_refusals_total{rule,source}`.
  - The shared cases are `tests/fixtures/fake-evidence.json` (60: 30+ refused phrasings including Test 6 and the
    ticket's five, multilingual cases, template cases and allowed diagrams), run by both test suites.
- **Prompt length.** The site's section prompt now lists badges and test results among what to leave out; the clause
  was shortened ("terminals" for "terminal windows") and the section gist trimmed from 470 to 455 characters so the
  prompt stays within its previous length (tests/image-plans.test.ts keeps it under 800).
- **Not built.** Rendering a badge or a test count as code (SVG) from a verified CI record: no store of CI runs
  exists, and the Lab capture is the existing genuine path. A later ticket can add it on top of the rule names.
- **Compatibility.** No migration, no new setting, no new request field. Requests that passed before still pass
  unless they ask for an artefact; the job API answers 400 with the reason as it did for screenshots.
- **Rollback.** Revert the pull request.
