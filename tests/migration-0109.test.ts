import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";

vi.mock("server-only", () => ({}));

import { migrateDb, migrationsDir } from "@/db/migrate";
import { merge } from "@/lib/editorial/discovery";
import { parseTopic } from "@/lib/seo-intel/x-topics";

/**
 * Migration 0109 (D-372): the topic discovery changes the owner chose (Phase 04 production readiness). Applies only
 * to a site whose seeds are still the seven reviewed; keeps hand edits made since; its rollback restores every value
 * from the gate row.
 */
const statements = (file: string) =>
  fs
    .readFileSync(file, "utf8")
    .split("--> statement-breakpoint")
    .map((x) => x.trim())
    .filter(Boolean);
const UP = path.resolve(migrationsDir(), "0109_discovery_owner_choices.sql");
const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0109_discovery_owner_choices.down.sql");

const SEEDS = ["kubernetes gateway api istio", "argocd app of apps", "terraform aws eks", "opentelemetry kubernetes", "litellm kubernetes", "devops", "aws updates"];
const LABELS = ["MCP & AI Agents", "Agentic Frameworks", "RAG & Vector Search", "LLMOps & Inference", "Kubernetes & EKS", "Argo CD & GitOps", "Gateway API & Istio", "Terraform & OpenTofu", "AWS Cloud & Bedrock", "OpenTelemetry & Observability", "GitHub Actions & CI/CD", "Cloud & Kubernetes Security", "Platform Engineering", "Python & FastAPI Tooling"];
const TOPICS = LABELS.map((l) => `${l} | ("${l}") -is:retweet lang:en`);
const GH = ["kubernetes/kubernetes", "istio/istio", "prometheus/prometheus", "argoproj/argo-cd", "langchain-ai/langchain", "crewAIInc/crewAI", "modelcontextprotocol/python-sdk", "grafana/grafana"];
const discovery = { enabled: true, x: { woeids: [], queries: [], useSpikeTopics: false }, news: { enabled: true }, seo: { contentGaps: true, contentIdeas: true }, dataforseo: { seeds: SEEDS, maxIdeas: 15 }, intervals: { x: 360, dataforseo: 1440, news: 60, gsc: 1440, ideas: 60 } };
const seo = { x: { enabled: true, topics: TOPICS, hourUtc: 1, monthlyRequestCap: 500 }, thresholds: { gapMinImpressions: 50 } };

describe("migration 0109", () => {
  let pg: PGlite;
  let db: Db;
  const run = async (file: string) => {
    for (const stmt of statements(file)) await db.execute(sql.raw(stmt));
  };
  const value = async (key: string) => rowsOf<{ value: Record<string, unknown> }>(await db.execute(sql`select value from setting where key = ${key}`))[0]?.value;
  const sources = async () => Object.fromEntries(rowsOf<{ url: string; enabled: boolean; type: string }>(await db.execute(sql`select url, enabled, type from news_sources where deleted_at is null order by url`)).map((r) => [r.url, r]));
  const put = (key: string, v: unknown) => db.execute(sql`insert into setting (key, value) values (${key}, ${JSON.stringify(v)}::jsonb) on conflict (key) do update set value = excluded.value`);

  beforeEach(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema }) as unknown as Db;
    await migrateDb(db); // 0109 included: nothing to change on an empty database
    await put("editorial_discovery", discovery);
    await put("seo", seo);
    for (const repo of GH) {
      await db.execute(sql`insert into news_sources (name, type, url, enabled) values (${repo}, 'github_releases', ${`https://api.github.com/repos/${repo}/releases?per_page=10`}, true)`);
    }
    // One of the project feeds was imported already (disabled), as Import starter sources would.
    await db.execute(sql`insert into news_sources (name, type, url, enabled) values ('Istio news', 'rss', 'https://istio.io/latest/news/feed.xml', false)`);
  }, 60_000);
  afterEach(async () => pg.close());

  it("did nothing on an empty database", async () => {
    const fresh = new PGlite();
    const freshDb = drizzle(fresh, { schema }) as unknown as Db;
    await migrateDb(freshDb);
    expect(rowsOf(await freshDb.execute(sql`select key from setting where key in ('editorial_discovery', 'seo')`))).toEqual([]);
    expect(rowsOf(await freshDb.execute(sql`select 1 from news_sources`))).toEqual([]);
    expect(rowsOf(await freshDb.execute(sql`select 1 from audit_log where action = 'migration.0109.discovery_owner_choices'`))).toEqual([]);
    await fresh.close();
  });

  it("applies the owner's choices once, and its rollback restores what was there", async () => {
    await run(UP);
    const d = merge(await value("editorial_discovery"));
    expect(d.dataforseo.seeds).toEqual(["kubernetes gateway api istio", "argocd app of apps", "terraform aws eks", "opentelemetry kubernetes", "litellm kubernetes", "mcp server", "ai agent framework", "kubernetes security", "llm inference kubernetes"]);
    expect(d.x.queries.map((q) => parseTopic(q).label)).toEqual(["MCP & AI Agents", "Kubernetes & EKS"]);
    expect(parseTopic(d.x.queries[0]!).query).toBe('("Model Context Protocol" OR "MCP server" OR "Claude MCP") -is:retweet lang:en');
    expect(d.intervals).toEqual({ x: 1440, dataforseo: 1440, news: 60, gsc: 1440, ideas: 60 });
    expect(d.x.useSpikeTopics).toBe(false);
    expect(d.x.woeids).toEqual([]);
    expect(d.enabled).toBe(true);
    const refresh = (await value("editorial_discovery"))!.seedRefreshId;
    expect(refresh).toMatch(/^[0-9a-f-]{36}$/);

    const s = (await value("seo")) as typeof seo;
    expect(s.x.topics.map((t) => t.split("|")[0]!.trim())).toEqual(LABELS.filter((l) => !["Python & FastAPI Tooling", "Platform Engineering", "GitHub Actions & CI/CD", "Terraform & OpenTofu"].includes(l)));
    expect(s.x.monthlyRequestCap).toBe(500);
    expect(s.thresholds.gapMinImpressions).toBe(50);

    const src = await sources();
    for (const url of ["https://istio.io/latest/news/feed.xml", "https://prometheus.io/blog/feed.xml", "https://blog.argoproj.io/feed", "https://pypi.org/rss/project/langchain/releases.xml", "https://pypi.org/rss/project/crewai/releases.xml", "https://pypi.org/rss/project/mcp/releases.xml", "https://pypi.org/rss/project/litellm/releases.xml"]) {
      expect(src[url]?.enabled, url).toBe(true);
    }
    expect(src["https://pypi.org/rss/project/crewai/releases.xml"]!.type).toBe("github_releases");
    for (const repo of GH) expect(src[`https://api.github.com/repos/${repo}/releases?per_page=10`]!.enabled, repo).toBe(["kubernetes/kubernetes", "grafana/grafana"].includes(repo));

    // Running it again changes nothing (the gate row exists and the values moved on).
    await run(UP);
    expect((await value("editorial_discovery"))!.seedRefreshId).toBe(refresh);
    expect(Object.keys(await sources())).toHaveLength(Object.keys(src).length);
    expect(rowsOf(await db.execute(sql`select 1 from audit_log where action = 'migration.0109.discovery_owner_choices'`))).toHaveLength(1);

    await run(DOWN);
    expect(await value("editorial_discovery")).toEqual(discovery);
    expect(((await value("seo")) as typeof seo).x.topics).toEqual(TOPICS);
    const back = await sources();
    expect(back["https://istio.io/latest/news/feed.xml"]!.enabled).toBe(false);
    expect(back["https://prometheus.io/blog/feed.xml"]).toBeUndefined();
    for (const repo of GH) expect(back[`https://api.github.com/repos/${repo}/releases?per_page=10`]!.enabled).toBe(true);
    expect(rowsOf(await db.execute(sql`select 1 from audit_log where action = 'migration.0109.discovery_owner_choices'`))).toEqual([]);
  });

  it("changes nothing on a site whose seed keywords differ", async () => {
    await put("editorial_discovery", { ...discovery, dataforseo: { seeds: ["devops", "aws updates", "my own seed"], maxIdeas: 15 } });
    await run(UP);
    expect(merge(await value("editorial_discovery")).x.queries).toEqual([]);
    expect(((await value("seo")) as typeof seo).x.topics).toEqual(TOPICS);
    expect((await sources())["https://api.github.com/repos/istio/istio/releases?per_page=10"]!.enabled).toBe(true);
    expect((await sources())["https://prometheus.io/blog/feed.xml"]).toBeUndefined();
  });

  it("keeps a value edited by hand since the review", async () => {
    await put("editorial_discovery", { ...discovery, x: { ...discovery.x, queries: ["Mine | kubernetes -is:retweet"] }, intervals: { ...discovery.intervals, x: 720 } });
    await run(UP);
    const d = merge(await value("editorial_discovery"));
    expect(d.x.queries).toEqual(["Mine | kubernetes -is:retweet"]);
    expect(d.intervals.x).toBe(720);
    expect(d.dataforseo.seeds).toContain("mcp server");
  });
});
