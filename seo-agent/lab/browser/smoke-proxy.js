'use strict';
// Smoke test of the browser's forced proxy (D-277, KAN-114), run by .github/workflows/lab-browser-image.yml beside a
// server started with LAB_BROWSER_PROXY_SERVER=http://127.0.0.1:4012 and a user and password: no internet needed.
// A fake proxy here answers every request itself. Checks that a page goes through it with the password, that a
// client's own proxy is ignored, and that a cluster name (the emulators') is not sent to it.
const http = require('http');
const { chromium } = require('playwright-core');

const ws = process.env.LAB_BROWSER_WS || 'ws://127.0.0.1:3000/';
const want = 'Basic ' + Buffer.from('smoke:smoke-pass').toString('base64');
const seen = [];

const proxy = http.createServer((req, res) => {
  seen.push(req.url);
  if (req.headers['proxy-authorization'] !== want) {
    res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="lab"' });
    res.end();
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end('<title>through the proxy</title>');
});

function check(ok, what) {
  if (!ok) throw new Error(`smoke-proxy: ${what}`);
  console.log(`ok: ${what}`);
}

(async () => {
  await new Promise(resolve => proxy.listen(4012, '127.0.0.1', resolve));
  const browser = await chromium.connect(ws);
  try {
    const a = await browser.newContext();
    const pa = await a.newPage();
    await pa.goto('http://example.test/');
    check(await pa.title() === 'through the proxy', 'a page goes through the proxy, with its password');

    const b = await browser.newContext({ proxy: { server: 'http://127.0.0.1:9' } });
    const pb = await b.newPage();
    await pb.goto('http://other.test/');
    check(await pb.title() === 'through the proxy', "a client's own proxy is ignored");

    const before = seen.length;
    const pc = await a.newPage();
    await pc.goto('http://lab-pool-keycloak.jithendar.svc.cluster.local:8080/', { timeout: 10000 }).catch(() => {});
    check(!seen.slice(before).some(u => u.includes('svc.cluster.local')), 'cluster names are not sent to the proxy');
  } finally {
    await browser.close();
    proxy.close();
  }
})().catch(e => {
  console.error(String(e && e.stack || e));
  process.exit(1);
});
