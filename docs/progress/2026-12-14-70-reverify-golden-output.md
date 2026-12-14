## Golden output on re-verify (D-299, KAN-134, 2026-12-14)

- Migration 0096 (`seo_post_reverify.golden`, `drift`) + rollback.
- `src/lib/editorial/reverify.ts`: golden output per command (latest good recording or accepted output), `expected`
  handed to the flow, drift stored from the report, `driftLivePosts`, `acceptReverifyOutput`.
- `POST /api/admin/posts/{id}/reverify/accept`; Lab re-verification panel lists drift with Accept new output; Needs
  attention warning row.
- seo-agent: `reverify.py` compares passing runs with `expected` (KAN-125 `compare`, `SEO_LAB_EXPECT_SIMILARITY` when
  set); `lab_verify.py` marks mismatched recordings `output_mismatch`.
- Tests: `tests/editorial-reverify.test.ts`, `seo-agent/tests/test_reverify_flow.py`, `seo-agent/tests/test_lab_markers.py`.
