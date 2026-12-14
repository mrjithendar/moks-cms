## Lab: headless Chromium pool emulator `browser` (D-259, KAN-111, 2026-12-14)

- `seo-agent/lab/browser/`: Dockerfile (Playwright 1.65.1 image by digest, uid 1001, Chromium download policy),
  `server.js` (run-server, downloads denied, visited URLs logged), `smoke.js`, package.json + lock.
- `.github/workflows/lab-browser-image.yml`: amd64 + arm64 build and smoke test; on master pushes
  `ghcr.io/mrjithendar/lab-emulators:browser-1.65.1`.
- `app/execution/lab_pool.py`: pool emulator `browser` (`LAB_BROWSER_WS`); `pool_for` takes the run's `emulators` list.
- `app/execution/lab.py`: pool names in `emulators` wake the pool; an off one is in `emulators_off`.
- `app/lab_runner.py`: `LAB_SCREENSHOT`; a saved PNG is the `capture="png"` image.
- `app/lab_packages.py`: npm tool `modules` (require scan, `NODE_PATH`); `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`.
- `lab/python-sets.toml` + `lab/sets/browser.*`: set `browser` (playwright 1.65.1). `lab/npm/playwright-core`.
- `app/flows/lab_verify.py`: writer note names the browser; no "Verified on emulator" flag for it.
- Tests: `tests/test_lab_browser.py`; `pytest tests/test_lab_*.py tests/test_drafting_and_lab.py` and `ruff check` pass.
- Manual steps: none in this repository. jithendar.com: Deployment/Service/ScaledObject/NetworkPolicy
  `lab-pool-browser`, `browser` in `SEO_LAB_POOL_EMULATORS`.
