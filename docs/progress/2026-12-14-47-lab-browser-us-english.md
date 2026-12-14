## Lab browser: US English by default (D-274, KAN-111, 2026-12-14)

- `server.js`: contexts without a locale get `LAB_BROWSER_LOCALE` (default `en-US`); a client's own locale wins.
- `smoke.js` checks `navigator.language`, `Accept-Language` and that a client's `de-DE` is kept.
- Writer note: pages are en-US; click the cookie notice before a screenshot (the browser's address is in Germany).
- Manual run before the change (2026-12-14): google.com came back as the German cookie notice; with `locale="en-US"`
  and "Reject all" clicked it showed the English home page.
- After merge: jithendar.com pins the new `browser-1.65.1` digest.
