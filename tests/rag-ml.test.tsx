import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests } from "@/db";
import { rowsOf } from "@/db/rows";
import type { RagMlModels } from "@/lib/rag/client";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => "/admin/settings/editorial", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
const admin: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
vi.mock("@/lib/session", () => ({ getSessionUser: async () => admin, requireRole: async () => admin, requireUser: async () => admin }));

const client = await import("@/lib/rag/client");
const { loadRagMl, NEEDS_ML } = await import("@/lib/rag/ml");
const { RagMlCard } = await import("@/components/seo/RagMlCard");

const TOKEN = "cms-token-0123456789abcdef";
const CFG = { url: "http://rag-api.test:8000", token: TOKEN, collection: "cms_content", serviceName: "moks-cms" };

const REGISTRY: RagMlModels = {
  models: [
    {
      kind: "fusion_weights",
      title: "Fusion weights",
      rule: "plain RRF",
      collection: "cms_content",
      decision: { mode: "model", label: "model v2", version: "v2", reason: "active: beat the rule on held-out data", override: "auto" },
      override_by: null,
      override_at: null,
      latest: null,
      history: [],
    },
    {
      kind: "router",
      title: "Query router",
      rule: "every collection",
      collection: "*",
      decision: { mode: "rule", label: "rule", version: null, reason: "no version trained yet", override: "auto" },
      override_by: null,
      override_at: null,
      latest: null,
      history: [],
    },
  ],
  unknown_kinds: [],
  database: true,
  refreshed_at: "2026-12-01T10:00:00+00:00",
  error: null,
  stale_after_days: 14,
  runs: [
    { id: 3, requested_at: "2026-12-01T09:00:00+00:00", requested_by: "schedule", kinds: [], status: "failed", started_at: "2026-12-01T09:00:01+00:00", finished_at: "2026-12-01T09:02:00+00:00", runner: "rag-ml-1", error: "its runner stopped before finishing" },
  ],
};

type Call = { method: string; url: string; body: unknown; auth: string | null };

/** rag-api's /ml endpoints, answering `status` (200 by default) and recording what was asked. */
function fakeRagApi(status = () => 200) {
  const calls: Call[] = [];
  let waiting = false;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method: init?.method ?? "GET", url, body, auth: new Headers(init?.headers).get("authorization") });
    const code = status();
    if (code !== 200) return Response.json({ detail: `refused (${code})` }, { status: code });
    if (url.endsWith("/ml/run")) {
      const queued = !waiting;
      waiting = true;
      return Response.json({ run: { ...REGISTRY.runs![0], id: 4, status: "requested", requested_by: "moks-cms", kinds: body.kinds }, queued }, { status: 202 });
    }
    return Response.json(REGISTRY);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("the rag client's /ml calls", () => {
  it("reads the registry, sets an override per collection and asks for a run", async () => {
    const rag = fakeRagApi();
    const opts = { fetchImpl: rag.fetchImpl, retries: 0 };
    expect((await client.mlModels(CFG, opts)).models).toHaveLength(2);
    await client.setMlOverride(CFG, "fusion_weights", "rule", "cms_content", opts);
    const asked = await client.requestMlRun(CFG, ["router"], opts);
    expect(asked).toMatchObject({ queued: true, run: { id: 4, kinds: ["router"] } });
    expect(rag.calls.map((c) => [c.method, c.url.replace(CFG.url, ""), c.body])).toEqual([
      ["GET", "/ml/models", undefined],
      ["PUT", "/ml/models/fusion_weights", { override: "rule", collection: "cms_content" }],
      ["POST", "/ml/run", { kinds: ["router"] }],
    ]);
    expect(rag.calls.every((c) => c.auth === `Bearer ${TOKEN}`)).toBe(true);
  });
});

describe("Settings → ML & retrieval: the moks-rag card", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    setDbForTests(undefined);
  });

  it("loads the registry live, says when Hybrid RAG is off and when the token lacks ml", async () => {
    await freshDb();
    vi.stubEnv("RAG_BEARER_TOKEN", "");
    expect(await loadRagMl()).toEqual({ status: "off" });

    vi.stubEnv("RAG_BEARER_TOKEN", TOKEN);
    vi.stubEnv("RAG_API_URL", CFG.url);
    vi.stubGlobal("fetch", fakeRagApi().fetchImpl);
    const ok = await loadRagMl();
    expect(ok).toMatchObject({ status: "ok", data: { database: true } });

    vi.stubGlobal("fetch", fakeRagApi(() => 403).fetchImpl);
    const refused = await loadRagMl();
    expect(refused).toMatchObject({ status: "error", forbidden: true });
    expect(renderToStaticMarkup(<RagMlCard state={refused} />)).toContain(NEEDS_ML.replace(/"/g, "&quot;").replace(/'/g, "&#x27;"));
  });

  it("shows each model per collection with its override, the runs and Run now", () => {
    const html = renderToStaticMarkup(<RagMlCard state={{ status: "ok", data: REGISTRY }} />);
    expect(html).toContain("moks-rag models");
    expect(html).toContain("Uses <strong>model v2</strong> · active: beat the rule on held-out data");
    expect(html).toContain('aria-label="Override for Fusion weights (cms_content)"');
    expect(html).toContain('aria-label="Override for Query router (every collection)"');
    expect(html).toContain("Run training now");
    expect(html).toMatch(/#3 <strong[^>]*>failed<\/strong> · weekly · every model/);
    expect(html).toContain("its runner stopped before finishing");
    expect(renderToStaticMarkup(<RagMlCard state={{ status: "off" }} />)).toContain("Hybrid RAG is not configured");
    const noDb = renderToStaticMarkup(<RagMlCard state={{ status: "ok", data: { ...REGISTRY, database: false, runs: [] } }} />);
    expect(noDb).toContain("every model uses its rule");
    expect(noDb).toContain("No run recorded yet.");
  });
});

describe("/api/admin/rag/models: overrides and Run now", () => {
  const req = (path: string, method: string, body?: unknown) =>
    new Request(`https://jithendar.com/api/admin/rag/models/${path}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const params = (kind: string) => ({ params: Promise.resolve({ kind }) });

  beforeEach(async () => {
    const db = await freshDb();
    await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
    vi.stubEnv("RAG_BEARER_TOKEN", TOKEN);
    vi.stubEnv("RAG_API_URL", CFG.url);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    setDbForTests(undefined);
  });

  it("sets an override in rag-api and audit-logs it", async () => {
    const route = await import("@/app/api/admin/rag/models/[kind]/route");
    const status = { code: 200 };
    const rag = fakeRagApi(() => status.code);
    vi.stubGlobal("fetch", rag.fetchImpl);

    expect((await route.PUT(req("Bad", "PUT", { override: "rule" }), params("Bad"))).status).toBe(404);
    expect((await route.PUT(req("router", "PUT", { override: "maybe" }), params("router"))).status).toBe(400);
    const set = await route.PUT(req("fusion_weights", "PUT", { override: "rule", collection: "cms_content" }), params("fusion_weights"));
    expect(set.status).toBe(200);
    expect(rag.calls.at(-1)).toMatchObject({ method: "PUT", url: `${CFG.url}/ml/models/fusion_weights`, body: { override: "rule", collection: "cms_content" } });
    const every = await route.PUT(req("router", "PUT", { override: "model" }), params("router"));
    expect(await every.json()).toMatchObject({ collection: "*" });

    status.code = 403; // the token's access rule has no "ml"
    const refused = await route.PUT(req("router", "PUT", { override: "rule" }), params("router"));
    expect(refused.status).toBe(502);
    expect((await refused.json()).error).toContain('needs "ml"');
    status.code = 503;
    expect((await route.PUT(req("router", "PUT", { override: "rule" }), params("router"))).status).toBe(503);

    vi.stubEnv("RAG_BEARER_TOKEN", "");
    const off = await route.PUT(req("router", "PUT", { override: "rule" }), params("router"));
    expect(off.status).toBe(503);
    expect((await off.json()).code).toBe("rag_off");

    const { getDb } = await import("@/db");
    const audit = rowsOf<{ action: string; target: string }>(await (await getDb()).execute(sql`select action, target from audit_log where action like 'rag.%' order by created_at`));
    expect(audit).toEqual([
      { action: "rag.ml.override", target: "fusion_weights/cms_content" },
      { action: "rag.ml.override", target: "router/*" },
    ]);
  });

  it("asks rag-api for a run: 202 when queued, 200 when one already waits", async () => {
    const route = await import("@/app/api/admin/rag/models/run/route");
    const rag = fakeRagApi();
    vi.stubGlobal("fetch", rag.fetchImpl);
    const first = await route.POST(req("run", "POST", { kinds: ["router"] }));
    expect(first.status).toBe(202);
    expect(await first.json()).toMatchObject({ queued: true, run: { status: "requested", kinds: ["router"] } });
    const again = await route.POST(req("run", "POST", {}));
    expect(again.status).toBe(200);
    expect(rag.calls.map((c) => c.body)).toEqual([{ kinds: ["router"] }, { kinds: [] }]);
    expect((await route.POST(req("run", "POST", { kinds: ["Nope!"] }))).status).toBe(400);

    const { getDb } = await import("@/db");
    const audit = rowsOf<{ action: string }>(await (await getDb()).execute(sql`select action from audit_log where action like 'rag.%'`));
    expect(audit.map((a) => a.action)).toEqual(["rag.ml.run", "rag.ml.run"]);
  });
});
