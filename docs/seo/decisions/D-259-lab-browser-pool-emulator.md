## D-259 Lab: a headless Chromium in the emulator pool, with internet access (KAN-111, 2026-12-14)

- **Why.** Lab runs could not drive a browser: Playwright and its browsers were left out of the Python sets for size
  (D-235). Articles need screenshots, tutorials have browser steps (log in to Keycloak, open a dashboard), and the
  site's own pages and the public pages an article links to need checking.
- **Pool only, never a sidecar.** The browser is pool emulator `browser` (`lab-pool-browser:3000`, D-238/D-245): its
  own pod, scaled from zero by KEDA on its demand key and woken within `SEO_LAB_POOL_WAKE_SECONDS`. A sidecar would
  share the lab pod's network, so internet for the browser would be internet for the lab command. The lab pod stays
  offline.
- **Image.** `seo-agent/lab/browser`: `mcr.microsoft.com/playwright:v1.65.1-noble` pinned by digest (Apache-2.0; not
  browserless, SSPL) with `playwright-core` from a committed lock, running `server.js` as the image's non-root
  `pwuser` (uid 1001). Workflow `lab-browser-image.yml` builds amd64 and arm64 on their own runners, smoke-tests each
  (screenshot, two connections share no cookies, a download is refused) and on master publishes
  `ghcr.io/mrjithendar/lab-emulators:browser-1.65.1`; jithendar.com pins its digest. 1.65.1 is the newest release at
  least two weeks old (D-41): 1.66.0 came out on 2026-12-10.
- **server.js** is Playwright's run-server (`PlaywrightServer`, no `--unsafe`: clients cannot set launch arguments,
  `executablePath` or the sandbox) with two additions:
  - every context refuses downloads (`acceptDownloads: "deny"`), whatever the client asks. The image also sets
    Chromium's managed policy `DownloadRestrictions: 3` in `/etc/opt/chrome_for_testing/policies/managed`, the folder
    Playwright's full Chromium (a Chrome for Testing build) reads; the workflow checked both CPU types.
    `chrome-headless-shell`, which a headless launch uses by default, reads no policy folder, so the server's deny is
    what applies there (the smoke test checks it);
  - every page the browser opens (`lab_browser_visit`), the first request to each other host (`lab_browser_host`) and
    every API request (`lab_browser_fetch`) is one JSON line on stdout, so Loki has it. Clients connect directly, so
    the server's log is the reliable one. The visited URLs are not in the run result.
- **Isolation.** run-server launches a browser process per connection and closes it when the client disconnects, so
  runs share no cookies or storage. Chromium runs with Playwright's default `chromiumSandbox: false` inside a non-root
  pod with no capabilities (a seccomp profile can follow with KAN-100).
- **Asking for it.** A command that mentions `playwright`, `LAB_BROWSER_WS` or `chromium.connect`, or runs the
  `playwright`/`playwright-core` commands, gets it; so does `lab:emulators=browser` or `emulators: ["browser"]` on
  `/internal/lab/run`. Pool names in the `emulators` list now wake the pool instead of being reported as unknown
  sidecars; a pool name that `SEO_LAB_POOL_EMULATORS` leaves out is reported in `emulators_off`. The run gets
  `LAB_BROWSER_WS=ws://lab-pool-browser.jithendar.svc.cluster.local:3000/`.
- **Clients, one version.** Python set `browser` (`playwright==1.65.1`, module `playwright`; its wheel carries a Node
  driver, no browsers) and npm tool `playwright-core@1.65.1` (command `playwright-core`; new `modules` key: a command
  that `require("playwright-core")`s installs it and gets its node_modules on `NODE_PATH`). The mirror env sets
  `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`. `tests/test_lab_browser.py` fails when the image, the two package.json files,
  their locks and the set name different versions; run-server refuses a client of another major.minor.
- **Screenshots.** A sandbox run gets `LAB_SCREENSHOT=/tmp/screenshot.png`. With `capture="png"`, a PNG the command
  saves there (at most 4 MiB) is the run's image; otherwise the terminal is rendered as before.
- **Flags and the writer.** A run on the browser is not flagged "Verified on emulator": it opened the real site. The
  writer note (D-248) says the lab has a browser for screenshots and UI checks when `browser` is in
  `SEO_LAB_POOL_EMULATORS`.
- **Network (jithendar.com).** Ingress only from sandbox lab pods on 3000; egress DNS, the pool's other emulators, and
  TCP 80/443 to `0.0.0.0/0` except private, link-local, CGNAT and the nodes' public addresses (pod and service CIDRs are
  inside 10.0.0.0/8). The pod stays in the mesh, as the tool cache does: it needs mTLS to reach the pool's emulators.
- **Sizing (delegated, D-245).** 1 CPU request and limit; memory 1 GiB request, 2 GiB limit; `/dev/shm` a 1 GiB
  memory emptyDir.
- **Not set (owner).** A cap on parallel browser runs and a screenshot size limit (both set by D-268: 2 runs, 4 MiB,
  1280×720), and a Cloudflare rule letting the cluster's egress through to jithendar.com. Not blocked: `page.request` / `page.evaluate(fetch)` can still read a
  page's bytes (the browser can act as a proxy, as the ticket says); they are logged, and the egress policy keeps them
  off the cluster's own addresses.
