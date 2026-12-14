## D-277 Lab browser: every website through a US address (KAN-114, 2026-12-14)

- **Why.** The lab browser goes out from the Contabo nodes in Germany. D-275 made pages US English, but sites that
  decide by address still treat it as a German visitor: google.com stayed on its German cookie notice. Owner decision
  2026-12-14: every website the lab browser opens goes through a US address, from a free Oracle Cloud Always Free VM
  in a US region running Squid (k8s-deployments `lab-us-proxy/`, KAN-114).
- **Browser server.** `seo-agent/lab/browser/server.js`: with `LAB_BROWSER_PROXY_SERVER` (and
  `LAB_BROWSER_PROXY_USERNAME`/`_PASSWORD`) set, every browser context gets that proxy, replacing any proxy the
  client asked for, so a lab script cannot go around it. `LAB_BROWSER_PROXY_BYPASS` (default
  `*.svc.cluster.local,*.cluster.local,lab-pool-*`) keeps the emulators' pages inside the cluster direct; Chromium
  never proxies loopback. Without a proxy, a client's own proxy is removed too, so every context goes out the same way.
- **Fail closed (later).** `LAB_BROWSER_PROXY_REQUIRED=true` refuses every context while no proxy is set. jithendar.com
  turns it on once the proxy is live; until then the browser goes out directly, as before.
- **Logs.** `lab_browser_listening` and `lab_browser_context` say `proxy: on|off`, never the address or password.
- **Checks.** `smoke-proxy.js` (lab-browser-image.yml) starts the server with a fake proxy on loopback: a page goes
  through it with the password, a client's own proxy is ignored, a cluster name is not sent to it, and the password
  is not in the log; a server with `LAB_BROWSER_PROXY_REQUIRED=true` and no proxy refuses a context. Run locally
  against Chromium 1.65.1 before the PR.
- **Writer note.** Websites see a visitor in the United States; a cookie notice that still appears is clicked away.
- **Deploy.** New browser image (jithendar.com pins its digest); the Deployment reads Secret `lab-browser-proxy`
  (written by k8s-deployments workflow "Lab US proxy"), optional until the proxy exists.
