'use strict';
// The lab's browser server (moks-cms D-259, KAN-111): Playwright's run-server, with two changes made here rather than
// trusted to each client:
//   - every browser context refuses downloads (acceptDownloads "deny"), whatever the client asked for; Chromium's
//     managed policy (DownloadRestrictions 3, see the Dockerfile) refuses them too;
//   - a context the client gives no locale gets US English (D-275, LAB_BROWSER_LOCALE, default en-US): navigator.language
//     and the Accept-Language header. The pod's internet address is in Germany (Contabo), so without it sites that
//     pick the language from the request show German; a client that sets its own locale keeps it;
//   - with LAB_BROWSER_PROXY_SERVER set (D-277, KAN-114), every context goes through that proxy (a US address: Squid
//     on an Oracle Cloud VM, k8s-deployments lab-us-proxy/), whatever proxy the client asked for or none; only the
//     names in LAB_BROWSER_PROXY_BYPASS (default: the cluster's own names, so emulator pages stay direct) skip it.
//     LAB_BROWSER_PROXY_REQUIRED=true refuses every context while no proxy is set, instead of going out directly;
//   - Chromium runs without the ACCEPT_CH frame (D-288, KAN-114): Google's servers ask for client hints during the TLS
//     handshake, Chromium then cancels the request to send it again with them, and through the proxy (whose password
//     Playwright answers for the browser) the second request never left: google.com, youtube.com, go.dev and
//     fonts.googleapis.com waited until the page timed out. Sites still get the hints from their Accept-CH header;
//   - every page the browser opens, the first request to each other host, and every API request (page.request,
//     context.request) are written to stdout as one JSON line each, so they reach Loki with the pod's logs.
// A client connects to ws://<host>:3000/ with chromium.connect(); each connection gets a browser process of its own,
// closed when the client disconnects, so no cookies or storage pass between lab runs. Clients cannot set launch
// arguments, executablePath or the sandbox (run-server without --unsafe).
const { remote, server } = require('playwright-core/lib/coreBundle');

const port = Number(process.env.LAB_BROWSER_PORT || 3000);
const MAX_URL = 2000;
const LOCALE = process.env.LAB_BROWSER_LOCALE || 'en-US';
const PROXY = process.env.LAB_BROWSER_PROXY_SERVER ? {
  server: process.env.LAB_BROWSER_PROXY_SERVER,
  bypass: process.env.LAB_BROWSER_PROXY_BYPASS || '*.svc.cluster.local,*.cluster.local,lab-pool-*',
  username: process.env.LAB_BROWSER_PROXY_USERNAME || undefined,
  password: process.env.LAB_BROWSER_PROXY_PASSWORD || undefined,
} : null;
const PROXY_REQUIRED = process.env.LAB_BROWSER_PROXY_REQUIRED === 'true';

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
  if (PROXY)
    options.proxy = { ...PROXY };
  else if (PROXY_REQUIRED)
    throw new Error('the lab browser has no proxy (LAB_BROWSER_PROXY_SERVER) and LAB_BROWSER_PROXY_REQUIRED is true');
  else
    delete options.proxy;  // without a proxy every context goes out the same way
  if (!options.locale)
    options.locale = LOCALE;
  const context = await newContext.call(this, progress, options);
  const id = ++contexts;
  const hosts = new Set();
  let visits = 0;
  log({ event: 'lab_browser_context', context: id, browser: this.options.name, locale: options.locale, proxy: PROXY ? 'on' : 'off' });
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

// Added to Playwright's own --disable-features list rather than as a second switch, which would replace that list.
// Checked here once: if a Playwright upgrade renames the method, the server stops instead of hanging on Google again.
const chromium = playwrightServer._playwright.chromium;
const innerDefaultArgs = chromium._innerDefaultArgs;
chromium._innerDefaultArgs = function (...args) {
  return innerDefaultArgs.apply(this, args).map(arg => arg.startsWith('--disable-features=') ? `${arg},AcceptCHFrame` : arg);
};
const disabled = chromium._innerDefaultArgs({ args: [], headless: true }).filter(arg => arg.startsWith('--disable-features='));
if (typeof innerDefaultArgs !== 'function' || disabled.length !== 1 || !disabled[0].slice(19).split(',').includes('AcceptCHFrame')) {
  log({ event: 'lab_browser_failed', error: 'could not add AcceptCHFrame to Chromium\'s --disable-features (D-288)' });
  process.exit(1);
}
playwrightServer.listen(port, '0.0.0.0').then(endpoint => {
  log({ event: 'lab_browser_listening', endpoint, proxy: PROXY ? 'on' : 'off', proxy_required: PROXY_REQUIRED });
}, error => {
  log({ event: 'lab_browser_failed', error: String(error) });
  process.exit(1);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    playwrightServer.close().catch(() => {}).finally(() => process.exit(0));
  });
}
