// A recipe's browser step (KAN-194, D-407), run by app/execution/lab_recipe_runner.py inside a Lab Job.
//
//   node /opt/lab-gui/browser-steps.mjs <step.json>
//
// step.json (written by the runner, already validated against the recipe):
//   { "browser": "chromium"|"firefox", "headless": bool, "profileDir": "<empty folder in the run's workspace>",
//     "artifactsDir": "<folder>", "actions": [{"goto": url} | {"wait_for": "load"|"networkidle"} |
//     {"expect_text": text} | {"expect_title": text} | {"screenshot": "name.png"}], "timeoutMs": n,
//     "maxScreenshots": n, "maxScreenshotBytes": n, "recordVideo": bool, "locale": "en-US" }
//
// Kept from the lab's browser pool (seo-agent/lab/browser/server.js): downloads refused, US English unless set, every
// context through LAB_BROWSER_PROXY_SERVER when it is set (LAB_BROWSER_PROXY_REQUIRED=true refuses to start without
// it). Added here: a fresh, empty profile per step (never a personal one), no permissions granted (no clipboard, no
// camera, no notifications), requests to internal and private addresses aborted, screenshots capped in number and
// size. Prints one JSON line per action and a final {"event":"browser_done"} line; never prints the proxy password.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ACTIONS = new Set(["goto", "wait_for", "expect_text", "expect_title", "screenshot"]);
const PRIVATE_SUFFIXES = [".svc", ".svc.cluster.local", ".cluster.local", ".internal", ".local", "localhost"];

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

export function isInternalHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (!host || PRIVATE_SUFFIXES.some((s) => host === s.replace(/^\./, "") || host.endsWith(s))) return true;
  const kind = isIP(host);
  if (kind === 0) return !host.includes(".");
  if (kind === 4) {
    const [a, b] = host.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  return host === "::1" || host === "::" || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith("::ffff:");
}

export function validateStep(step) {
  if (!["chromium", "firefox"].includes(step.browser)) throw new Error("browser must be chromium or firefox");
  if (!Array.isArray(step.actions) || step.actions.length === 0) throw new Error("actions must be a non-empty list");
  for (const a of step.actions) {
    const keys = Object.keys(a || {});
    if (keys.length !== 1 || !ACTIONS.has(keys[0]) || typeof a[keys[0]] !== "string") throw new Error(`action not allowed: ${JSON.stringify(a)}`);
    if (keys[0] === "screenshot" && !/^[a-z0-9][a-z0-9_.-]{0,62}\.png$/.test(a.screenshot)) throw new Error("bad screenshot name");
    if (keys[0] === "goto") {
      const u = new URL(a.goto);
      if (!["https:", "http:"].includes(u.protocol) || u.username || u.password || isInternalHost(u.hostname)) throw new Error("goto refused");
    }
  }
  const entries = readdirSync(step.profileDir);
  if (entries.length !== 0) throw new Error("the browser profile folder is not empty: a fresh profile is required");
  return step;
}

function proxyOptions() {
  const server = (process.env.LAB_BROWSER_PROXY_SERVER || "").trim();
  if (!server) {
    if (process.env.LAB_BROWSER_PROXY_REQUIRED === "true") throw new Error("LAB_BROWSER_PROXY_REQUIRED is set and no proxy is configured");
    return undefined;
  }
  const proxy = { server, bypass: process.env.LAB_BROWSER_PROXY_BYPASS || ".svc,.cluster.local,localhost,127.0.0.1" };
  if (process.env.LAB_BROWSER_PROXY_USERNAME) proxy.username = process.env.LAB_BROWSER_PROXY_USERNAME;
  if (process.env.LAB_BROWSER_PROXY_PASSWORD) proxy.password = process.env.LAB_BROWSER_PROXY_PASSWORD;
  return proxy;
}

async function main() {
  const step = validateStep(JSON.parse(readFileSync(process.argv[2], "utf8")));
  const pw = require("playwright");
  const proxy = proxyOptions();
  const context = await pw[step.browser].launchPersistentContext(step.profileDir, {
    headless: step.headless !== false,
    acceptDownloads: false,
    locale: step.locale || process.env.LAB_BROWSER_LOCALE || "en-US",
    permissions: [],
    viewport: { width: 1280, height: 720 },
    ...(proxy ? { proxy } : {}),
    ...(step.recordVideo ? { recordVideo: { dir: step.artifactsDir, size: { width: 1280, height: 720 } } } : {}),
  });
  emit({ event: "browser_started", browser: step.browser, headless: step.headless !== false, proxy: proxy ? "on" : "off" });
  let blocked = 0;
  await context.route("**/*", (route) => {
    let host = "";
    try {
      host = new URL(route.request().url()).hostname;
    } catch {
      return route.continue();
    }
    if (/^(data|blob|about):/.test(route.request().url())) return route.continue();
    if (isInternalHost(host)) {
      blocked += 1;
      return route.abort("blockedbyclient");
    }
    return route.continue();
  });
  const page = context.pages()[0] || (await context.newPage());
  page.setDefaultTimeout(step.timeoutMs || 30000);
  let shots = 0;
  let failed = false;
  for (const action of step.actions) {
    const [verb, arg] = Object.entries(action)[0];
    const t0 = Date.now();
    try {
      if (verb === "goto") {
        const res = await page.goto(arg, { waitUntil: "load" });
        emit({ event: "action", verb, ok: true, status: res ? res.status() : null, ms: Date.now() - t0 });
      } else if (verb === "wait_for") {
        await page.waitForLoadState(arg === "networkidle" ? "networkidle" : "load");
        emit({ event: "action", verb, ok: true, ms: Date.now() - t0 });
      } else if (verb === "expect_text") {
        // innerText follows CSS, so a heading styled uppercase reads "EXAMPLE DOMAIN": compare without case.
        const body = await page.locator("body").innerText();
        const ok = body.toLowerCase().includes(String(arg).toLowerCase());
        failed ||= !ok;
        // On a miss, keep the page title (capped) so a failure can be told apart from a challenge or error page.
        emit({ event: "action", verb, ok, ...(ok ? {} : { title: (await page.title()).slice(0, 200), text: body.slice(0, 120) }), ms: Date.now() - t0 });
      } else if (verb === "expect_title") {
        const title = await page.title();
        const ok = title.includes(arg);
        failed ||= !ok;
        emit({ event: "action", verb, ok, title: title.slice(0, 200), ms: Date.now() - t0 });
      } else if (verb === "screenshot") {
        if (shots >= step.maxScreenshots) throw new Error(`screenshot limit (${step.maxScreenshots}) reached`);
        const file = path.join(step.artifactsDir, arg);
        await page.screenshot({ path: file, fullPage: false });
        shots += 1;
        // The page's text, written beside the screenshot (KAN-215, D-420): the CMS checks it for sensitive details
        // before the screenshot is stored. It covers the whole page, more than the viewport shows, so a check on it
        // errs on the safe side. Capped; never sent anywhere by this helper.
        const pageText = await page.evaluate(() => (document.body ? document.body.innerText : "")).catch(() => "");
        writeFileSync(`${file}.text.txt`, String(pageText).slice(0, 200000));
        const size = statSync(file).size;
        const ok = size <= step.maxScreenshotBytes;
        failed ||= !ok;
        emit({ event: "action", verb, ok, file: arg, bytes: size, ms: Date.now() - t0 });
      }
    } catch (e) {
      failed = true;
      emit({ event: "action", verb, ok: false, error: String(e).split("\n")[0].slice(0, 300), ms: Date.now() - t0 });
      break;
    }
  }
  await context.close();
  emit({ event: "browser_done", ok: !failed, screenshots: shots, blockedInternal: blocked });
  return failed ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      emit({ event: "browser_done", ok: false, error: String(e).split("\n")[0].slice(0, 300) });
      process.exit(2);
    },
  );
}
