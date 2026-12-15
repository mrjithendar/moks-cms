import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import type { Actor } from "../posts";

/**
 * Suggested starter sources (docs/news/SOURCES.md). Imported **disabled**: the owner reviews each source's terms and
 * enables it. Verified 2026-11-10 from this repository's development machine: every URL answered HTTP 200 with a feed or
 * JSON content type, and its host's robots.txt allows the path for the news desk's User-Agent (evaluated with the site's
 * own robots parser). Not included, and why:
 * - GitHub `…/releases.atom`: github.com's robots.txt disallows `/*.atom$` for every crawler → the official REST API
 *   (`api.github.com/repos/{owner}/{repo}/releases`) is used instead, 60 unauthenticated requests/hour, so these poll
 *   every 6 hours. Phase 04 correction: production news runs on 2026-12-13 recorded every GitHub release source refused
 *   with "robots.txt of api.github.com does not allow fetching …", and other runs fetched them, so the earlier note that
 *   api.github.com has no robots.txt does not hold. The desk honours robots.txt as it is served; a rate-limited 403 for
 *   robots.txt now counts as a temporary refusal (callbacks.ts robotsFor), so these sources are refused whenever
 *   api.github.com's robots.txt refuses them (docs/engineering/topic-discovery-yield.md).
 * Phase 04 production readiness (2026-12-15): where a project publishes its own feed, that feed replaces the GitHub API
 * source, so fewer sources depend on api.github.com's robots.txt. Checked on 2026-12-15: istio.io's robots.txt only
 * disallows /v0.* and /v1.*, prometheus.io's has no rules, blog.argoproj.io's (Medium) does not disallow /feed, and
 * pypi.org's does not disallow /rss/ (it disallows /simple/, /packages/, /pypi/<name>/json and /search). PyPI release feeds use
 * the `github_releases` type because that type means "a release feed": the desk then skips dev and pre-release uploads
 * by their version (feeds.py is_prerelease_title) and names a bare version after its project ("crewai 1.15.51").
 * Sources already in news_sources are not changed; the import only adds URLs that are missing.
 * - Azure blog feed: its robots.txt disallows the path for generic crawlers.
 * - NVD CVE API 2.0: needs date-range parameters per request; add it as a json_api source with your own query (SOURCES.md).
 */
type Starter = { name: string; type: "rss" | "atom" | "json_api" | "github_releases"; url: string; credibility: number; interval: number; hints: string[]; terms: string };

const PYPI = (project: string, hints: string[]): Starter => ({ name: `${project} releases (PyPI)`, type: "github_releases", url: `https://pypi.org/rss/project/${project}/releases.xml`, credibility: 0.9, interval: 360, hints, terms: "PyPI terms of use; release metadata is the project's own. Summaries with a link only." });

const GH = (repo: string, hints: string[]): Starter => ({ name: `${repo} releases (GitHub API)`, type: "github_releases", url: `https://api.github.com/repos/${repo}/releases?per_page=10`, credibility: 0.95, interval: 360, hints, terms: "GitHub REST API terms; release notes are the project's own. Unauthenticated: 60 requests/hour per IP." });

export const STARTER_SOURCES: Starter[] = [
  { name: "Kubernetes blog", type: "rss", url: "https://kubernetes.io/feed.xml", credibility: 0.95, interval: 120, hints: ["kubernetes"], terms: "CC BY 4.0 (kubernetes.io). Summarise and link; do not republish." },
  { name: "AWS What's New", type: "rss", url: "https://aws.amazon.com/about-aws/whats-new/recent/feed/", credibility: 0.9, interval: 60, hints: ["aws-cloud"], terms: "AWS Site Terms. Summaries with attribution and a link only." },
  { name: "AWS News Blog", type: "rss", url: "https://aws.amazon.com/blogs/aws/feed/", credibility: 0.9, interval: 120, hints: ["aws-cloud"], terms: "AWS Site Terms. Summaries with attribution and a link only." },
  { name: "CNCF blog", type: "rss", url: "https://www.cncf.io/feed/", credibility: 0.8, interval: 180, hints: ["kubernetes", "devops-sre"], terms: "CNCF site terms; many posts are guest posts (check the author)." },
  { name: "HashiCorp blog", type: "rss", url: "https://www.hashicorp.com/blog/feed.xml", credibility: 0.85, interval: 180, hints: ["infrastructure-as-code"], terms: "HashiCorp website terms. Summaries with a link only." },
  { name: "Google Cloud blog", type: "rss", url: "https://cloudblog.withgoogle.com/rss/", credibility: 0.85, interval: 180, hints: ["aws-cloud", "ai-engineering"], terms: "Google terms of service. Summaries with a link only." },
  { name: "OpenAI news", type: "rss", url: "https://openai.com/news/rss.xml", credibility: 0.8, interval: 180, hints: ["ai-engineering", "ai-agents"], terms: "OpenAI terms of use. Summaries with a link only." },
  { name: "CISA Known Exploited Vulnerabilities", type: "json_api", url: "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json", credibility: 0.95, interval: 360, hints: ["cybersecurity"], terms: "US government work (public domain in the US); cite CISA." },
  GH("kubernetes/kubernetes", ["kubernetes"]),
  GH("hashicorp/terraform", ["infrastructure-as-code"]),
  { name: "Istio news", type: "rss", url: "https://istio.io/latest/news/feed.xml", credibility: 0.95, interval: 360, hints: ["kubernetes"], terms: "istio.io content under CC BY 4.0. Summarise and link; do not republish." },
  { name: "Prometheus blog", type: "atom", url: "https://prometheus.io/blog/feed.xml", credibility: 0.9, interval: 360, hints: ["devops-sre"], terms: "prometheus.io website terms. Summaries with a link only." },
  { name: "Argo project blog", type: "rss", url: "https://blog.argoproj.io/feed", credibility: 0.85, interval: 360, hints: ["kubernetes", "devops-sre"], terms: "Medium terms of service; posts are the Argo project's. Summaries with a link only." },
  GH("Kong/kong", ["kubernetes", "devops-sre"]),
  GH("grafana/grafana", ["devops-sre"]),
  PYPI("langchain", ["ai-agents"]),
  PYPI("crewai", ["ai-agents"]),
  PYPI("mcp", ["ai-agents"]),
  PYPI("litellm", ["ai-engineering"]),
  GH("modelcontextprotocol/typescript-sdk", ["ai-agents"]),
];

/** Insert the starter sources that are not there yet (by URL), all disabled. Returns how many were added. */
export async function importStarterSources(actor: Actor) {
  const db = await getDb();
  let added = 0;
  for (const s of STARTER_SOURCES) {
    const r = rowsOf<{ id: string }>(
      await db.execute(sql`
        insert into news_sources (name, type, url, topic_hints, credibility, fetch_interval_minutes, enabled, terms_note, created_by)
        select ${s.name}, ${s.type}, ${s.url}, ${`{${s.hints.join(",")}}`}::text[], ${s.credibility}, ${s.interval}, false, ${s.terms}, ${actor.label}
        where not exists (select 1 from news_sources where url = ${s.url} and deleted_at is null) returning id`),
    );
    added += r.length;
  }
  await audit(actor, "news.source.import_starters", "news_sources", { added });
  return { added, total: STARTER_SOURCES.length };
}
