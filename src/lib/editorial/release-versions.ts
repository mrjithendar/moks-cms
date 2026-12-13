import { z } from "zod";
import { CallbackError } from "../seo-agent/callbacks";
import { headerFetcher, type FetchResult } from "../seo-intel/crawler";

/**
 * Release versions (D-214, KAN-48): the researcher's `release_versions` tool. Does a version of a provider, product or
 * package exist, when was it published, and which is the latest: answered from the official registry's own API, never
 * from memory or a blog.
 *
 * Why a tool of its own: the Terraform Registry's pages are drawn by JavaScript (a fetch returns no text) and release
 * pages on GitHub are not official sources (D-191), so before this a draft's version claims ("the lock file records AWS
 * provider 6.69.1") could never be sourced and always reached the editor as unsupported.
 *
 * Each ecosystem reads one fixed registry host over the guarded fetcher (https, DNS checked in the socket, no other
 * host, redirects re-checked). The answer carries `sourceUrl`, the registry's human page for that version: the URL the
 * researcher cites, so the fact enters the brief with an official source.
 */

export const ECOSYSTEMS = ["terraform-provider", "hashicorp", "pypi", "npm"] as const;
export type Ecosystem = (typeof ECOSYSTEMS)[number];

/** The only hosts this tool ever reaches: the registries' own APIs. */
export const RELEASE_HOSTS = ["registry.terraform.io", "api.releases.hashicorp.com", "pypi.org", "registry.npmjs.org"] as const;

/** Versions listed as `recent`, newest first. */
const RECENT = 15;

const NAME: Record<Ecosystem, RegExp> = {
  "terraform-provider": /^[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9-]{0,63}$/,
  hashicorp: /^[a-z0-9][a-z0-9-]{0,63}$/,
  pypi: /^[a-z0-9][a-z0-9._-]{0,99}$/,
  npm: /^(?:@[a-z0-9][a-z0-9._~-]{0,100}\/)?[a-z0-9][a-z0-9._~-]{0,100}$/,
};
const VERSION = /^[0-9a-z][0-9a-z.+_-]{0,63}$/i;

const body = z.object({
  ecosystem: z.enum(ECOSYSTEMS),
  name: z.string().trim().toLowerCase().min(1).max(214),
  version: z.string().trim().max(64).optional().nullable(),
});

export type Release = { version: string; publishedAt: string | null };
export type ReleaseAnswer = {
  ecosystem: Ecosystem;
  name: string;
  /** The registry page for the version asked about (else the latest): the URL to cite. */
  sourceUrl: string;
  latest: Release | null;
  recent: Release[];
  /** Only when a version was asked about. */
  requested?: { version: string; exists: boolean; publishedAt: string | null; /** A short version ("6.70"): the releases it covers. */ covers?: string[] };
  note?: string;
};
export type ReleaseFailure = { ecosystem: Ecosystem; name: string; status: number; error: string };

/** Sends the request headers; tests pass a stub. */
export type JsonFetcher = (url: string, headers: Record<string, string>) => Promise<FetchResult>;

function fetcher(): JsonFetcher {
  return headerFetcher([...RELEASE_HOSTS], { timeoutMs: 15_000, maxBytes: 2_000_000, maxRedirects: 3 });
}

class Missing extends Error {}
class Failed extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function getJson(f: JsonFetcher, url: string, accept = "application/json"): Promise<unknown> {
  const r = await f(url, { Accept: accept });
  if (r.status === 404) throw new Missing(url);
  if (r.error || r.status !== 200) throw new Failed(r.error ?? `${new URL(url).hostname} answered ${r.status}`, r.status);
  if (r.truncated) throw new Failed(`${new URL(url).hostname} sent more than the 2 MB this tool reads`, r.status);
  if (accept !== "application/json") return r.body;
  try {
    return JSON.parse(r.body);
  } catch {
    throw new Failed(`${new URL(url).hostname} did not send JSON`, r.status);
  }
}

/** The answer's 404 for a version: absent, not an error. */
async function orMissing<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof Missing) return null;
    throw e;
  }
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

async function terraformProvider(f: JsonFetcher, name: string, version: string | null): Promise<Omit<ReleaseAnswer, "ecosystem" | "name">> {
  const base = `https://registry.terraform.io/v1/providers/${name}`;
  const p = obj(await getJson(f, base));
  const all = Array.isArray(p.versions) ? p.versions.map(str).filter((v): v is string => Boolean(v)) : [];
  const latest = str(p.version);
  const recent = sortVersions(all).slice(0, RECENT).map((v) => ({ version: v, publishedAt: v === latest ? str(p.published_at) : null }));
  const out: Omit<ReleaseAnswer, "ecosystem" | "name"> = {
    sourceUrl: `https://registry.terraform.io/providers/${name}/${version && all.includes(version) ? version : (latest ?? "latest")}`,
    latest: latest ? { version: latest, publishedAt: str(p.published_at) } : null,
    recent,
  };
  if (version) {
    const exists = all.includes(version);
    const one = exists ? obj(await orMissing(getJson(f, `${base}/${version}`))) : {};
    out.requested = { version, exists, publishedAt: str(one.published_at) };
    // "6.70" is how people write 6.70.x: name the releases it covers rather than answer a bare "no".
    const covers = exists ? [] : sortVersions(all.filter((v) => v.startsWith(`${version}.`))).slice(0, RECENT);
    if (covers.length) out.requested.covers = covers;
  }
  return out;
}

async function hashicorp(f: JsonFetcher, name: string, version: string | null): Promise<Omit<ReleaseAnswer, "ecosystem" | "name">> {
  const base = `https://api.releases.hashicorp.com/v1/releases/${name}`;
  const list = await getJson(f, `${base}?limit=20`);
  const rows = (Array.isArray(list) ? list : []).map(obj);
  const recent = rows.map((r) => ({ version: str(r.version) ?? "", publishedAt: str(r.timestamp_created) })).filter((r) => r.version).slice(0, RECENT);
  const stable = rows.find((r) => r.is_prerelease !== true && str(r.version));
  const latest = stable ? { version: str(stable.version)!, publishedAt: str(stable.timestamp_created) } : null;
  const out: Omit<ReleaseAnswer, "ecosystem" | "name"> = { sourceUrl: `https://releases.hashicorp.com/${name}/${latest?.version ? `${latest.version}/` : ""}`, latest, recent };
  if (version) {
    const one = await orMissing(getJson(f, `${base}/${version}`));
    out.requested = { version, exists: one !== null, publishedAt: one ? str(obj(one).timestamp_created) : null };
    if (one) out.sourceUrl = `https://releases.hashicorp.com/${name}/${version}/`;
  }
  return out;
}

/** PyPI: the project's release feed (small, newest first, with dates) and, for one version, its JSON page. */
async function pypi(f: JsonFetcher, name: string, version: string | null): Promise<Omit<ReleaseAnswer, "ecosystem" | "name">> {
  const xml = String(await getJson(f, `https://pypi.org/rss/project/${name}/releases.xml`, "application/rss+xml, application/xml"));
  const feed = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)]
    .map((m) => ({ version: (/<title>([^<]*)<\/title>/.exec(m[1]!)?.[1] ?? "").trim(), publishedAt: isoDate((/<pubDate>([^<]*)<\/pubDate>/.exec(m[1]!)?.[1] ?? "").trim()) }))
    .filter((r) => r.version);
  // A pre-release (a, b, rc, dev) is never "latest"; a project that ships daily dev builds may have none in the feed.
  const latest = feed.find((r) => !/[a-z]/i.test(r.version.replace(/\.post\d+$/i, ""))) ?? null;
  const out: Omit<ReleaseAnswer, "ecosystem" | "name"> = { sourceUrl: `https://pypi.org/project/${name}/${latest ? `${latest.version}/` : ""}`, latest, recent: feed.slice(0, RECENT) };
  if (!latest && feed.length) out.note = `No stable release among the feed's last ${feed.length} uploads (pre-releases only).`;
  if (version) {
    const one = obj(await orMissing(getJson(f, `https://pypi.org/pypi/${name}/${version}/json`)));
    const exists = Object.keys(one).length > 0;
    const files = Array.isArray(one.urls) ? one.urls.map(obj) : [];
    out.requested = { version, exists, publishedAt: exists ? (str(files[0]?.upload_time_iso_8601) ?? null) : null };
    if (exists) out.sourceUrl = `https://pypi.org/project/${name}/${version}/`;
  }
  return out;
}

/** npm: the latest dist-tag and, for one version, its manifest (the registry's per-version documents carry no date). */
async function npm(f: JsonFetcher, name: string, version: string | null): Promise<Omit<ReleaseAnswer, "ecosystem" | "name">> {
  const pkg = name.replace("/", "%2F");
  const latestDoc = obj(await getJson(f, `https://registry.npmjs.org/${pkg}/latest`));
  const latestVersion = str(latestDoc.version);
  const out: Omit<ReleaseAnswer, "ecosystem" | "name"> = {
    sourceUrl: `https://www.npmjs.com/package/${name}${latestVersion ? `/v/${latestVersion}` : ""}`,
    latest: latestVersion ? { version: latestVersion, publishedAt: null } : null,
    recent: [],
    note: "npm's registry gives no release dates here; the versions page on npmjs.com lists them.",
  };
  if (version) {
    const one = await orMissing(getJson(f, `https://registry.npmjs.org/${pkg}/${version}`));
    out.requested = { version, exists: one !== null, publishedAt: null };
    if (one) out.sourceUrl = `https://www.npmjs.com/package/${name}/v/${version}`;
  }
  return out;
}

function isoDate(s: string): string | null {
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** Newest first by numeric parts, a pre-release after its release ("6.0.0" before "6.0.0-beta1"). */
export function sortVersions(vs: string[]): string[] {
  const key = (v: string) => {
    const [core, pre] = v.split(/-(.*)/s, 2) as [string, string | undefined];
    return { nums: core!.split(".").map((n) => Number.parseInt(n, 10) || 0), pre: pre ?? null };
  };
  return [...new Set(vs)].sort((a, b) => {
    const x = key(a);
    const y = key(b);
    for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
      const d = (y.nums[i] ?? 0) - (x.nums[i] ?? 0);
      if (d) return d;
    }
    if (x.pre === y.pre) return 0;
    if (x.pre === null) return -1;
    if (y.pre === null) return 1;
    return y.pre.localeCompare(x.pre, "en", { numeric: true });
  });
}

const LOOKUP: Record<Ecosystem, (f: JsonFetcher, name: string, version: string | null) => Promise<Omit<ReleaseAnswer, "ecosystem" | "name">>> = {
  "terraform-provider": terraformProvider,
  hashicorp,
  pypi,
  npm,
};

/** POST /editorial/research/release-versions — the researcher's release_versions tool (D-214). */
export async function releaseVersionsCallback(raw: unknown, f: JsonFetcher = fetcher()): Promise<ReleaseAnswer | ReleaseFailure> {
  const p = body.safeParse(raw ?? {});
  if (!p.success) throw new CallbackError(`Invalid request: ${p.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  const { ecosystem } = p.data;
  const name = p.data.name;
  if (!NAME[ecosystem].test(name)) throw new CallbackError(`Invalid request: “${name.slice(0, 120)}” is not a ${ecosystem} name${ecosystem === "terraform-provider" ? " (namespace/type, e.g. hashicorp/aws)" : ""}.`, 400, "invalid");
  const version = p.data.version ? p.data.version.replace(/^v(?=\d)/i, "") : null;
  if (version !== null && !VERSION.test(version)) throw new CallbackError(`Invalid request: “${version.slice(0, 64)}” is not a version.`, 400, "invalid");
  try {
    return { ecosystem, name, ...(await LOOKUP[ecosystem](f, name, version)) };
  } catch (e) {
    if (e instanceof Missing) return { ecosystem, name, status: 404, error: `${name} is not in the ${ecosystem} registry.` };
    if (e instanceof Failed) return { ecosystem, name, status: e.status, error: e.message.slice(0, 300) };
    throw e;
  }
}
