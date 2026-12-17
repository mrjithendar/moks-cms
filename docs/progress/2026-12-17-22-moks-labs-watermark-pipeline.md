## MOKS-Labs watermark pipeline: branded public copies, private masters (D-430, KAN-195 follow-up, 2026-12-17)

- `src/lib/lab-brand/` (new): settings, mark, placement, pixel checks, still and GIF derivation, service. Fonts bundled
  in `src/lib/lab-brand/fonts/` with `fonts.conf`; `Dockerfile` copies them and sets `FONTCONFIG_FILE`;
  `next.config.ts` traces them.
- Migration 0139 (`lab_brand_settings`, `lab_media_derivative`); rollback `src/db/rollback/0139_lab_brand.down.sql`.
- `src/lib/lab-experiments/media/service.ts`: approval publishes branded copies only; `rebrandAsset`; quarantine,
  expiry and chart regeneration retire copies; branded copies refused as new captures or renders.
- `src/lib/lab-experiments/publish/`: evidence links point at the published branded article copy and carry the
  master's hash.
- `src/components/HowWeTested.tsx`: "Verified by MOKS-Labs" only for signed, countersigned, passing evidence.
- API: `/api/admin/lab/brand`; media route action `rebrand`.
- Tests: `tests/lab-brand.test.ts` (new), `tests/lab-media.test.ts`, `tests/lab-publication.test.ts`,
  `tests/lab-signed-evidence.test.ts`.
- Not deployed. Manual steps: none before deploy; after deploy, approved Phase 36 assets (none in production) would
  need `rebrand`.
