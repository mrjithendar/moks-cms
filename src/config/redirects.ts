/**
 * The site's permanent redirects (308), answered by the proxy (src/proxy.ts). The map is the site's
 * config/redirects.json, read at server start (config/site-files.ts): a JSON array of {"source", "destination"},
 * both site-relative paths. Every source must resolve in one hop: a destination may never be another source.
 */
import { isGone } from "./gone";
import { readSiteJson } from "./site-files";

export type Redirect = { source: string; destination: string };

export const redirects: Redirect[] = readSiteJson<Redirect[]>("config/redirects.json", []);

const bySource = new Map(redirects.map((r) => [r.source.length > 1 ? r.source.replace(/\/+$/, "") : r.source, r.destination]));

/** The destination for a path (trailing slashes ignored), or undefined. */
export function redirectFor(pathname: string): string | undefined {
  return bySource.get(pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname);
}

/**
 * Whether the proxy answers this path from the site folder before any page renders: a 308 from config/redirects.json
 * or a 410 from config/gone.json (src/proxy.ts siteFileRules; they win even over live content). Such a URL never
 * belongs in the sitemaps, the feeds or llms.txt. Exact paths, trailing slashes ignored: the files have no patterns.
 * Database redirects (Admin → Redirects) need no check here: they apply only where nothing is live.
 */
export function isRedirectedOrGone(pathname: string): boolean {
  return isGone(pathname) || redirectFor(pathname) !== undefined;
}
