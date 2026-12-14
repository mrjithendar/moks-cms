## D-297 Lab browser: Chromium without the ACCEPT_CH frame (KAN-114, 2026-12-14)

- **Why.** Through the US proxy (D-277), Chromium never loaded www.google.com, youtube.com, go.dev or
  fonts.googleapis.com: the page waited until its timeout, while Bing, Wikipedia and chromium.org loaded in about a
  second, and Firefox and Playwright's request API got Google's page through the same proxy. Squid and a packet capture
  on the proxy VM (k8s-deployments diagnose action) showed the TLS handshake finishing and then no request from
  Chromium. Chromium's network log showed the cause: Google's servers send an ACCEPT_CH frame (the client hints they
  want) during the handshake; Chromium cancels the request to send it again with those hints, and through a proxy whose
  password Playwright answers for the browser, the second request never left.
- **Change.** `seo-agent/lab/browser/server.js` adds `AcceptCHFrame` to Playwright's own `--disable-features` list for
  every Chromium the server launches (a second `--disable-features` switch would replace Playwright's list). Chromium
  then sends each request once. Sites still get client hints they ask for in their `Accept-CH` response header, from
  the next request on. Tried in the browser pod through the proxy: google.com, youtube.com, go.dev,
  fonts.googleapis.com, mail.google.com and bing.com all load in 0.6–3 s. `--disable-http2` fixed it too, but would
  slow every site.
- **Check.** At start the server builds Chromium's default arguments once and stops (`lab_browser_failed`) unless there
  is one `--disable-features` with `AcceptCHFrame` in it, so a Playwright upgrade that renames the patched method
  fails the image's smoke test instead of hanging on Google again. Chromium's command line cannot be read from a
  client (`Browser.getBrowserCommandLine` needs `--enable-automation`; `chrome://version` is not served).
- **Deploy.** New browser image; jithendar.com pins its digest.

_Renumbered from D-288 on 2026-12-14: #502 (large run size) took D-288 at the same time. The comments in `seo-agent/lab/browser/server.js` still say D-288; they mean this decision._
