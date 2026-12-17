## Watermarked export bundles and evidence report (D-433, KAN-216 follow-up, 2026-12-17)

- `src/lib/lab-experiments/publish/bundle.ts`: link and embedded-media scan over every file, branded and original
  sha256 per evidence item, the "Not verified by signed Lab evidence" note, and refusal of an unearned badge.
- `service.ts`: per-item checks for approval, revision, branding version, private or master copies and stored bytes;
  `regenerate` list on a blocked bundle; `evidenceReport` builds the downloadable report.
- `report.ts` (new): self-contained HTML evidence report with the MOKS-Labs mark and checked branded `export` copies.
- Route `/api/admin/lab/experiments/[id]/publication?report=<id>` serves it as an attachment, or 409 with what to
  regenerate.
- Tests: `tests/lab-publication.test.ts`. Not deployed. No migration. No manual steps.
