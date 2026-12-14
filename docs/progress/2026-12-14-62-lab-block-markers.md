## Lab block markers, expected output, hidden setup/teardown, negative control (D-290, KAN-125, 2026-12-14)

- `seo-agent/app/execution/lab_markers.py` (new): marker parsing, expected-output comparison, the step and
  negative-control scripts, the reader body without lab-only blocks.
- `seo-agent/app/execution/lab.py`: `VerifiableBlock.markers`; hidden blocks are not steps; skipped blocks do not count
  toward `SEO_LAB_MAX_COMMANDS`; `strip_verify_fence_attrs` also removes hidden blocks and regex expectations.
- `seo-agent/app/flows/lab_verify.py`: outcomes and flags per marker, the negative control run, transcript outcomes,
  writer note (`_markers_note`).
- `seo-agent/app/execution/evidence.py`: a lab-checked expected-output block counts as `asserted`, not unrecorded.
- `seo-agent/app/config.py`, `app/lab_settings.py`, `.env.example`: `SEO_LAB_EXPECT_SIMILARITY` (no default).
- `src/lib/mdx/lab-blocks.ts` (new), `compile.ts`, `html.ts`: the site and the preview drop lab-only blocks.
- `src/lib/editorial/lab-transcript.ts`, `src/components/seo/LabTranscript.tsx`: the new outcomes.
- `docs/seo/LAB_BLOCK_MARKERS.md` (new): the syntax for authors.
- Tests: `seo-agent/tests/test_lab_markers.py`, `tests/lab-only-blocks.test.ts`; related seo-agent lab, provenance and
  transcript tests, ruff and mypy run locally (pass). The rest is left to CI.
