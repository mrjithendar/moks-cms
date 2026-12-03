import { NextResponse, type NextRequest } from "next/server";
import { isGone } from "@/config/gone";
import { redirectFor } from "@/config/redirects";
import { isIndexableHost } from "@/config/site";
import { clientIp } from "@/lib/client-ip";
import { REQUEST_METHOD_HEADER } from "@/lib/demo";
import { indexNowKey, INDEXNOW_KEY_PATTERN } from "@/lib/indexnow-key";
import { MAINTENANCE_EXEMPT, maintenancePage, maintenanceState } from "@/lib/site-config/maintenance";
import { recordRequest } from "@/lib/metrics";
import { databaseRedirect, recordRedirectHit } from "@/lib/redirects";
import { articleAddress, MARKDOWN_VARIANT_HEADER, prefersMarkdown } from "@/lib/seo/agent-request";
import { isHealthProbe, loggedPath } from "@/lib/request-log";
import { currentTraceId } from "@/lib/trace";

const PREVIEW_COOKIE = "site_preview";

const NOINDEX = "noindex, nofollow";

/** An upstream request id is kept only if it is short and plain (it is echoed into logs and headers). */
const REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;

/** NextResponse.next() or a rewrite (the Markdown route): the app answers, with its own status. */
const appRenders = (response: NextResponse) => response.headers.has("x-middleware-next") || response.headers.has("x-middleware-rewrite");

/** One JSON access-log line per request (static assets excluded by the matcher, health probes skipped). */
function accessLog(request: NextRequest, response: NextResponse, requestId: string) {
  // NextResponse.next() means the app renders it; only proxy-decided responses have a final status here.
  const decided = appRenders(response) ? {} : { status: response.status };
  // Plain stdout write: the proxy must stay dependency-free and fast.
  process.stdout.write(
    `${JSON.stringify({
      time: new Date().toISOString(),
      level: "info",
      msg: "request",
      // `event` and `route` are among the fields the cluster's log collector keeps (see lib/log.ts).
      event: "http_request",
      service: "jithendar-com",
      requestId,
      // The proxy runs inside Next's request span: the same trace id is on the app's log lines and the
      // `http_request_completed` line, which has the final status and duration.
      traceId: currentTraceId(),
      method: request.method,
      route: loggedPath(request.nextUrl.pathname),
      ...decided,
      ip: clientIp(request.headers),
      userAgent: request.headers.get("user-agent")?.slice(0, 200) ?? null,
    })}\n`,
  );
}

/** IndexNow key file at the site root ({key}.txt), proving ownership to participating search engines. */
async function indexNowKeyFile(request: NextRequest): Promise<NextResponse | null> {
  const m = /^\/([A-Za-z0-9-]{8,128})\.txt$/.exec(request.nextUrl.pathname);
  if (!m) return null;
  const key = await indexNowKey();
  if (!key || !INDEXNOW_KEY_PATTERN.test(key) || m[1] !== key) return null;
  return new NextResponse(key, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}

export async function proxy(request: NextRequest) {
  const started = performance.now();
  const incoming = request.headers.get("x-request-id");
  const requestId = incoming && REQUEST_ID.test(incoming) ? incoming : crypto.randomUUID();
  const early = (await indexNowKeyFile(request)) ?? (await maintenance(request)) ?? siteFileRules(request) ?? (await databaseRules(request));
  const markdown = early ? null : await markdownForAgents(request, requestId);
  const response = early ?? markdown?.rewrite ?? route(request, requestId);
  // The article URL answers HTML or Markdown by the Accept header (D-125): every answer there says so to caches.
  if (markdown?.vary && response.headers.has("x-middleware-next")) response.headers.append("Vary", "Accept");
  response.headers.set("x-request-id", requestId);
  // Next's span for the proxy pass always says 200, so answers decided here (redirects, 410, 503) are counted here.
  if (!appRenders(response)) recordRequest(request.method, "proxy", response.status, (performance.now() - started) / 1000);
  if (process.env.ACCESS_LOG !== "false" && process.env.NODE_ENV !== "test" && !isHealthProbe(request.nextUrl.pathname)) accessLog(request, response, requestId);
  return response;
}

/** 410 Gone, for config/gone.json and for redirect rows marked Gone (Admin → Redirects): search engines drop the URL. */
function gone(): NextResponse {
  return new NextResponse("410 Gone\n", {
    status: 410,
    headers: { "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": NOINDEX },
  });
}

/** A permanent redirect in one hop; the request's query string is kept when the destination has none. */
function permanent(destination: string, request: NextRequest): NextResponse {
  const url = new URL(destination, request.url);
  if (!url.search) url.search = request.nextUrl.search;
  return NextResponse.redirect(url, 308);
}

/** The site folder's rules (config/gone.json, then config/redirects.json): they win over everything else (D-122). */
function siteFileRules(request: NextRequest): NextResponse | null {
  const { pathname } = request.nextUrl;
  if (isGone(pathname)) return gone();
  // The site's permanent redirects (config/redirects.json), in one hop, before the trailing-slash rule.
  const destination = redirectFor(pathname);
  return destination ? permanent(destination, request) : null;
}

/** Paths a database redirect can never have (lib/live-paths.ts APP_SEGMENTS): not looked up at all. */
const NO_DATABASE_RULES = /^\/(admin|api|_next)(\/|$)/;

/**
 * Redirects and 410 rows from the database (Admin → AI & SEO → Redirects, renamed slugs), after the file rules and
 * only where nothing is live (lib/redirects.ts databaseRedirect). A staff member previewing drafts (preview cookie) is
 * left to the pages, which look redirects up themselves, as before. The hit is counted in memory, never awaited.
 */
async function databaseRules(request: NextRequest): Promise<NextResponse | null> {
  const { pathname } = request.nextUrl;
  if (NO_DATABASE_RULES.test(pathname) || isHealthProbe(pathname) || request.cookies.has(PREVIEW_COOKIE)) return null;
  const rule = await databaseRedirect(pathname);
  if (!rule) return null;
  recordRedirectHit(rule.from);
  return rule.gone ? gone() : permanent(rule.to, request);
}

/** The request headers the app gets. */
function forwardedHeaders(request: NextRequest, requestId: string, markdownVariant?: "file" | "negotiated"): Headers {
  // Forward the request id to the app (route handlers, server actions, onRequestError read x-request-id).
  const headers = new Headers(request.headers);
  headers.set("x-request-id", requestId);
  // The method as the app should trust it (overwrites any client value): demo accounts may only read (lib/demo.ts).
  headers.set(REQUEST_METHOD_HEADER, request.method);
  // Only the proxy says a request is for an article's Markdown version (overwrites any client value).
  if (markdownVariant) headers.set(MARKDOWN_VARIANT_HEADER, markdownVariant);
  else headers.delete(MARKDOWN_VARIANT_HEADER);
  return headers;
}

/**
 * Markdown versions of articles for AI agents (D-125; Settings → Search & SEO → Content for AI agents). While they are
 * on: `/<collection>/<slug>.md` is rewritten to the Markdown route, and so is the article's own URL when the request's
 * Accept header prefers text/markdown and agents may read that article (lib/seo/agent-access.ts agentAccess; anything
 * else gets the HTML page, as before). Either way the article URL's answers carry `Vary: Accept`. Only GET and HEAD of
 * an address shaped like an article are looked at; a staff member previewing drafts is left to the pages.
 */
async function markdownForAgents(request: NextRequest, requestId: string): Promise<{ rewrite?: NextResponse; vary: boolean } | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const address = articleAddress(request.nextUrl.pathname);
  if (!address || request.cookies.has(PREVIEW_COOKIE)) return null;
  const { effectiveAgentContent } = await import("@/lib/seo/agent-settings");
  if (!(await effectiveAgentContent()).markdown) return null;
  const rewrite = (variant: "file" | "negotiated") => {
    const url = request.nextUrl.clone();
    url.pathname = `/api/markdown/${address.collection}/${address.slug}`;
    url.search = "";
    const res = NextResponse.rewrite(url, { request: { headers: forwardedHeaders(request, requestId, variant) } });
    if (!isIndexableHost(request.headers.get("host"))) res.headers.set("X-Robots-Tag", NOINDEX);
    return res;
  };
  if (address.md) return { rewrite: rewrite("file"), vary: false };
  if (!prefersMarkdown(request.headers.get("accept"))) return { vary: true };
  const [{ getPublishedArticle }, { agentAccess }] = await Promise.all([import("@/lib/content"), import("@/lib/seo/agent-access")]);
  const article = await getPublishedArticle(address.collection, address.slug, { preview: false }).catch(() => undefined);
  return article && agentAccess(article) ? { rewrite: rewrite("negotiated"), vary: false } : { vary: true };
}

function route(request: NextRequest, requestId: string): NextResponse {
  const indexable = isIndexableHost(request.headers.get("host"));

  const { pathname } = request.nextUrl;
  if (pathname.length > 1 && pathname.endsWith("/")) {
    // A plain URL: NextURL re-applies the trailing slash when formatted.
    const url = new URL(request.url);
    url.pathname = pathname.replace(/\/+$/, "") || "/";
    return NextResponse.redirect(url, 308);
  }

  const response = NextResponse.next({ request: { headers: forwardedHeaders(request, requestId) } });
  if (!indexable) response.headers.set("X-Robots-Tag", NOINDEX);
  // Draft previews (admin-only, see lib/site-config): never cached by anyone, never indexed.
  if (request.cookies.has(PREVIEW_COOKIE)) {
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("X-Robots-Tag", NOINDEX);
  }
  // A client's invoice (/invoice/<token>): private to whoever holds the link, so never cached and never indexed.
  // (The site-wide Referrer-Policy in next.config.ts already keeps the path out of the Referer sent to Razorpay.)
  if (pathname.startsWith("/invoice/")) {
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("X-Robots-Tag", NOINDEX);
  }
  return response;
}

/**
 * Maintenance mode (Admin → Appearance → General): public pages answer 503 with Retry-After, which tells
 * crawlers to come back later without dropping pages from the index (robots settings are not touched).
 * Admins and authors keep browsing the site; sign-in, admin, account and API routes stay up.
 */
async function maintenance(request: NextRequest): Promise<NextResponse | null> {
  const { pathname } = request.nextUrl;
  if (MAINTENANCE_EXEMPT.test(pathname)) return null;
  const state = await maintenanceState();
  if (!state.enabled) return null;
  if ([...request.cookies.getAll()].some((c) => c.name.endsWith("session_token"))) {
    const { getAuth } = await import("@/lib/auth");
    const session = await (await getAuth()).api.getSession({ headers: request.headers }).catch(() => null);
    const role = (session?.user as { role?: string } | undefined)?.role;
    if (role === "admin" || role === "author") return null;
  }
  const { getPublishedConfig } = await import("@/lib/site-config/store");
  const siteName = (await getPublishedConfig()).config.general.siteName;
  return new NextResponse(maintenancePage(siteName, state.message), {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Retry-After": String(state.retryAfterMinutes * 60),
      "Cache-Control": "no-store",
    },
  });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image).*)"],
};
