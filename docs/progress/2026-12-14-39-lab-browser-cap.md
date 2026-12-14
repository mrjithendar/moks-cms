## Lab browser: parallel cap 2, 4 MiB screenshots, 1280×720 (D-268, KAN-111, 2026-12-14)

- `SEO_LAB_BROWSER_MAX_PARALLEL` (unset = no cap): browser runs over it wait up to the start timeout for a slot, then
  do not start with a message naming the setting. jithendar.com sets 2.
- Screenshot limit stays 4 MiB (`MAX_MEDIA_BYTES`); runner sets `LAB_SCREENSHOT_VIEWPORT=1280x720` (Playwright's
  default); writer note says so. Lab settings screen lists the cap.
- Tests in `seo-agent/tests/test_lab_browser.py`.
