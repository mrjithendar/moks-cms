'use strict';
// Smoke test for the lab's browser image (D-259), run by .github/workflows/lab-browser-image.yml in a second container
// beside the server: no internet needed. Checks a screenshot, that two connections share no cookies, that a
// download is refused even when the client asks to accept downloads, and that pages default to US English (D-274)
// unless the client sets its own locale.
const http = require('http');
const { chromium } = require('playwright-core');

const ws = process.env.LAB_BROWSER_WS || 'ws://127.0.0.1:3000/';

const site = http.createServer((req, res) => {
  if (req.url === '/file') {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename=x.bin' });
    res.end('not for the lab');
    return;
  }
  const head = { 'Content-Type': 'text/html' };
  if (req.url === '/login') head['Set-Cookie'] = 'session=run-one; Path=/';
  res.writeHead(200, head);
  res.end(`<title>lab</title><a id="dl" href="/file" download>file</a><p id="lang">${req.headers['accept-language'] || ''}</p>`);
});

function check(ok, what) {
  if (!ok) throw new Error(`smoke: ${what}`);
  console.log(`ok: ${what}`);
}

(async () => {
  await new Promise(resolve => site.listen(4011, '127.0.0.1', resolve));
  const one = await chromium.connect(ws);
  const two = await chromium.connect(ws);
  try {
    const a = await one.newContext({ acceptDownloads: true });
    const pa = await a.newPage();
    await pa.goto('http://127.0.0.1:4011/login');
    const b = await two.newContext();
    const pb = await b.newPage();
    await pb.goto('http://127.0.0.1:4011/');
    check((await a.cookies()).length === 1 && (await b.cookies()).length === 0, 'two connections share no cookies');

    check(await pb.evaluate(() => navigator.language) === 'en-US', 'a context without a locale is US English');
    check((await pb.textContent('#lang')).startsWith('en-US'), 'and asks sites for US English (Accept-Language)');
    const c = await two.newContext({ locale: 'de-DE' });
    const pc = await c.newPage();
    check(await pc.evaluate(() => navigator.language) === 'de-DE', "a client's own locale is kept");
    await c.close();

    const png = await pa.screenshot();
    check(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), `screenshot is a PNG (${png.length} bytes)`);

    let saved = false;
    try {
      const [download] = await Promise.all([pa.waitForEvent('download', { timeout: 10000 }), pa.click('#dl')]);
      const failure = await download.failure();
      if (!failure) {
        await download.saveAs('/tmp/smoke-download.bin');
        saved = true;
      }
    } catch (e) {
      // no download event at all: refused
    }
    check(!saved, 'a download is refused');
  } finally {
    await one.close();
    await two.close();
    site.close();
  }
})().catch(e => {
  console.error(String(e && e.stack || e));
  process.exit(1);
});
