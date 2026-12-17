## MOKS-Labs mark on Lab recordings and clips (D-432, KAN-194 and KAN-215 follow-up, 2026-12-17)

- CMS: `src/lib/lab-brand/motion.ts` (new) plans the mark per motion variant and checks the copy the FFmpeg job sends
  back; `motion-callback.ts` (new) is `POST /internal/seo-agent/lab/media/brand`; approval of a clip or recording
  publishes the branded `article` and `download` copies only.
- seo-agent: `app/execution/lab_brand_motion.py` (new) brands with one bounded FFmpeg run per variant and checks every
  frame; `HttpWebApp.lab_media_brand`; `lab_media upload` runs the pass after sending captures.
- Lab GUI image copies the new module; its workflow brands a real recording. CI installs FFmpeg for the seo-agent tests.
- Tests: `seo-agent/tests/test_lab_brand_motion.py` (new), `tests/lab-media.test.ts`, the contract test.
- Not deployed. No manual steps.
