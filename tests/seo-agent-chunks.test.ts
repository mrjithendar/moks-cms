import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { AgentError, articleIndexOverview } = await import("@/lib/seo-agent/client");
const { GUIDE } = await import("@/lib/user-guide");

const env = { SEO_AGENT_URL: "http://agent:8080/", SEO_AGENT_TOKEN: "t".repeat(40) };

function fake(status = 200, body: unknown = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { calls, deps: { fetchImpl, env } };
}

const path = (c: { url: string }) => c.url.replace("http://agent:8080", "");

describe("Article index client (/admin/article-index → seo-agent app/rag_index.py, D-119)", () => {
  it("reads the overview with the bearer token and GET only", async () => {
    const body = { backend: "moks-rag", available: true, reason: "", collection: "cms_content", url: "http://rag-api.rag.svc.cluster.local:8000", documents: 41, error: null };
    const f = fake(200, body);
    expect(await articleIndexOverview(f.deps)).toEqual(body);
    expect(f.calls.map((c) => [c.init.method, path(c)])).toEqual([["GET", "/article-index"]]);
    expect((f.calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${"t".repeat(40)}`);
  });

  it("surfaces the agent's refusal with its status", async () => {
    const f = fake(503, { error: "starting" });
    const err = await articleIndexOverview(f.deps).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect(err).toMatchObject({ status: 503 });
  });

  it("no longer browses the agent's pgvector table", () => {
    const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
    expect(read("src/lib/seo-agent/client.ts")).not.toContain("/chunks");
    expect(read("src/app/admin/article-index/page.tsx")).not.toContain("chunkRows");
  });
});

describe("LanceDB is gone (D-103)", () => {
  it("has no menu entry, guide entry or callback route; the old address redirects to the article index", () => {
    const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
    expect(read("src/app/admin/layout.tsx")).not.toContain("/admin/lancedb");
    expect(read("src/lib/admin-menu.ts")).not.toContain("/admin/lancedb");
    expect(GUIDE.some((e) => e.href === "/admin/lancedb")).toBe(false);
    expect(read("src/lib/seo-agent/internal-server.ts")).not.toContain("lancedb");
    expect(read("src/app/admin/lancedb/page.tsx")).toContain('redirect("/admin/article-index")');
  });
});
