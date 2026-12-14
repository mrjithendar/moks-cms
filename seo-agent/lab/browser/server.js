'use strict';
// The lab's browser server (moks-cms D-259, KAN-111): Playwright's run-server, with two changes made here rather than
// trusted to each client:
//   - every browser context refuses downloads (acceptDownloads "deny"), whatever the client asked for; Chromium's
//     managed policy (DownloadRestrictions 3, see the Dockerfile) refuses them too;
//   - a context the client gives no locale gets US English (D-275, LAB_BROWSER_LOCALE, default en-US): navigator.language
//     and the Accept-Language header. The pod's internet address is in Germany (Contabo), so without it sites that
//     pick the language from the request show German; a client that sets its own locale keeps it;
//   - every page the browser opens, the first request to each other host, and every API request (page.request,
//     context.request) are written to stdout as one JSON line each, so they reach Loki with the pod's logs.
// A client connects to ws://<host>:3000/ with chromium.connect(); each connection gets a browser process of its own,
// closed when the client disconnects, so no cookies or storage pass between lab runs. Clients cannot set launch
// arguments, executablePath or the sandbox (run-server without --unsafe).
const { remote, server } = require('playwright-core/lib/coreBundle');

const port = Number(process.env.LAB_BROWSER_PORT || 3000);
const MAX_URL = 2000;
const LOCALE = process.env.LAB_BROWSER_LOCALE || 'en-US';

function log(fields) {
  process.stdout.write(JSON.stringify({ time: new Date().toISOString(), ...fields }) + '\n');
}

// The URL without credentials; data: and blob: URLs by their scheme only (they can be megabytes long).
function where(raw) {
  try {
    const u = new URL(String(raw));
    if (u.protocol === 'data:' || u.protocol === 'blob:')
      return { url: u.protocol, host: '' };
    u.username = '';
    u.password = '';
    return { url: u.href.slice(0, MAX_URL), host: u.host };
  } catch {
    return { url: String(raw).slice(0, 200), host: '' };
  }
}

let contexts = 0;
const newContext = server.Browser.prototype.newContext;
server.Browser.prototype.newContext = async function (progress, options) {
  options.acceptDownloads = 'deny';
  if (!options.locale)
    options.locale = LOCALE;
  const context = await newContext.call(this, progress, options);
  const id = ++contexts;
  const hosts = new Set();
  let visits = 0;
  log({ event: 'lab_browser_context', context: id, browser: this.options.name, locale: options.locale });
  context.on('request', request => {
    const { url, host } = where(request.url());
    if (request.isNavigationRequest()) {
      visits++;
      if (host) hosts.add(host);
      log({ event: 'lab_browser_visit', context: id, method: request.method(), url, host });
    } else if (host && !hosts.has(host)) {
      hosts.add(host);
      log({ event: 'lab_browser_host', context: id, url, host });
    }
  });
  context.fetchRequest?.on('request', event => {
    const { url, host } = where(event.url);
    log({ event: 'lab_browser_fetch', context: id, method: event.method, url, host });
  });
  context.on('close', () => log({ event: 'lab_browser_context_closed', context: id, visits, hosts: [...hosts].slice(0, 50) }));
  return context;
};

const playwrightServer = new remote.PlaywrightServer({ mode: 'default', path: '/', maxConnections: Infinity });
playwrightServer.listen(port, '0.0.0.0').then(endpoint => {
  log({ event: 'lab_browser_listening', endpoint });
}, error => {
  log({ event: 'lab_browser_failed', error: String(error) });
  process.exit(1);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    playwrightServer.close().catch(() => {}).finally(() => process.exit(0));
  });
}
