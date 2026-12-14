## Lab browser: Google pages load through the proxy (D-288, KAN-114, 2026-12-14)

- Cause found with the k8s-deployments diagnose capture and Chromium's network log: Google's ACCEPT_CH frame makes
  Chromium cancel and resend the request, and through the proxy the resend never left.
- `server.js` adds `AcceptCHFrame` to Playwright's `--disable-features` list; the server stops at start if the flag is missing.
- Tried in the live browser pod through the proxy: Google, YouTube, go.dev, Google Fonts, Gmail and Bing load in
  0.6–3 s.
- Next: jithendar.com pins the new browser image digest; then the google.com screenshot, then
  `LAB_BROWSER_PROXY_REQUIRED=true`.
