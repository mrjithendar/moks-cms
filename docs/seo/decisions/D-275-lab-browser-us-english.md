## D-275 Lab browser: US English by default (KAN-111, 2026-12-14)

- **Why.** The lab browser reaches the internet from the Contabo nodes, which are in Germany. A context with no locale
  took Chromium's default, and sites that choose the language from the request showed German: a screenshot of
  google.com on 2026-12-14 was Google's German cookie notice. The owner asked for US English permanently.
- **What.** `seo-agent/lab/browser/server.js` gives every browser context the client opens without a `locale` the
  locale `LAB_BROWSER_LOCALE` (unset = `en-US`): `navigator.language` and the `Accept-Language` header. A client that
  sets its own locale keeps it. The `lab_browser_context` log line now names the locale. Time zone and geolocation are
  left alone.
- **Cookie notices.** The address is still German, so EU cookie notices (Google's among them) still appear, now in
  English. The writer's note (`_browser_note`, `seo-agent/app/flows/lab_verify.py`) tells scripts to click the notice's
  reject or accept button before the screenshot. The server does not click them or set consent cookies: that is
  site-by-site and would change what the reader of an article sees.
- **Checks.** `smoke.js` (lab-browser-image.yml) checks that a context without a locale is `en-US` in
  `navigator.language` and in the `Accept-Language` a site receives, and that `de-DE` set by a client is kept.
- **Deploy.** A new browser image: jithendar.com pins its digest (seo-agent-55-lab-pool.yaml).
