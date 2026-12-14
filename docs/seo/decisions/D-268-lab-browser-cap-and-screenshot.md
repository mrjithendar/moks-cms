## D-268 Lab browser: two runs at once, 4 MiB screenshots, 1280×720 pages (KAN-111, 2026-12-14)

- **Why.** D-259 left three browser limits to the owner. Owner decision 2026-12-14: at most 2 lab runs use the
  browser at once, screenshots stay capped at 4 MiB per PNG, and the default page size is 1280×720.
- **Parallel cap.** `SEO_LAB_BROWSER_MAX_PARALLEL` (seo-agent; unset or 0 = no cap). jithendar.com sets `2` in the
  `seo-agent-config` ConfigMap. The LabManager (`seo-agent/app/execution/lab.py`) holds a slot for every sandbox run
  whose pool list includes `browser` (the Playwright command scan or `emulators: ["browser"]`, as D-259 decides),
  from before the pool wake until the run ends. A run over the cap waits for a slot, at most the start timeout
  (`SEO_LAB_START_TIMEOUT_SECONDS`), the same as emulator slots (D-231); still busy after that, it does not start:
  exit 124, `not_started`, "every browser slot was busy … (SEO_LAB_BROWSER_MAX_PARALLEL)". Runs that do not need the
  browser never wait for it. The flow's HTTP call to the lab allows one more start time for that wait.
- **Why in the agent, not the server.** `server.js` builds Playwright's `PlaywrightServer` itself with
  `maxConnections: Infinity`; a lower number there refuses the extra connection instead of queueing it, and changing
  it means a new browser image and digest pin. The agent's cap queues, so the server stays as it is. The cap counts
  runs, not connections: a script that opens several connections in one run is still one run.
- **Screenshot size.** `MAX_MEDIA_BYTES` (4 MiB, `seo-agent/app/lab_runner.py`) is kept: a PNG at `LAB_SCREENSHOT`
  over it is not used and the block's image is its terminal output, as before.
- **Viewport.** 1280×720 is Playwright's own default viewport, so a script that sets none already gets it. The lab
  runner also sets `LAB_SCREENSHOT_VIEWPORT=1280x720` as a hint, and the writer's note says pages are 1280×720 and
  that a viewport shot is better than a full-page one (which can pass 4 MiB). A script that sets its own viewport wins.
- **Still open (owner).** The Cloudflare rule letting the cluster's egress through to jithendar.com (D-259).
