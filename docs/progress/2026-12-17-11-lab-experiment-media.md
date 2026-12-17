## Lab experiment media: screenshots, terminal captures, recordings, charts, clips and GIFs (D-420, KAN-215, Phase 36, 2026-12-17)

- Runner records the display it used and each screenshot's page text; captures only from the Job's own Xvfb
  (`:90`-`:139`) or headless, never the owner's desktop.
- `lab_media.py`: capture manifest and bounded offline FFmpeg renders (limits, timeout, size cap, source unchanged).
- Migration 0130: `lab_media_asset` with run, revision, hash, source data, chart input, alt text, caption, safety
  findings, retention and review status.
- Checks before storage: type, size, SVG content, redacted terminal text, blocked screenshots with sensitive text.
- Charts only from valid benchmark summaries, every value rechecked against the raw records.
- Owner approval copies to R2; quarantine removes the R2 copy and keeps source data; `LAB_MEDIA` kill switch.
- Tests: `tests/lab-media.test.ts`, `seo-agent/tests/test_lab_media.py`.
- Open: no FFmpeg in the GUI image yet; Lab Manager hand-off to the CMS not wired; no capture on linux-lab.
