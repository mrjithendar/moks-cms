import { eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";

/**
 * The services the editorial automation depends on (D-149): whether each is configured, its state, when it last worked,
 * and a live test. Built only from the checks that already exist (LiteLLM health, the SEO agent's status, sync history,
 * the RAG and Reddit checks); nothing here holds or returns a credential. Since D-154 they are part of the directory in
 * Settings → Integrations (lib/integration-health.ts adds the other services), and the categories that use them show
 * them as "Connections used here". Test results are kept in one setting, "editorial_integration_tests" (its name is
 * from D-149; every integration's last test is kept there), so the directory shows the last one.
 */
export const INTEGRATIONS = ["litellm", "seo-agent", "x-api", "gsc", "ga4", "dataforseo", "rag", "reddit"] as const;
export type IntegrationId = (typeof INTEGRATIONS)[number];

export type IntegrationState = "ok" | "degraded" | "down" | "not configured";

export type IntegrationStatus = {
  id: IntegrationId;
  label: string;
  /** The settings section that configures it (lib/settings-areas.ts; a section of Integrations except Reddit's). */
  section: string;
  state: IntegrationState;
  detail: string;
  /** When it last did its job (a sync, a check), when known. */
  lastSuccessAt: string | null;
  /** Whether Test can check it now (configured and testable without spending a paid request). */
  testable: boolean;
  lastTest: { ok: boolean; detail: string; at: string } | null;
};

const TESTS_KEY = "editorial_integration_tests";
const LABELS: Record<IntegrationId, { label: string; section: string }> = {
  litellm: { label: "LiteLLM (LLM gateway)", section: "llm" },
  "seo-agent": { label: "SEO agent", section: "seo-agent" },
  "x-api": { label: "X API", section: "x-api" },
  gsc: { label: "Google Search Console", section: "search-console" },
  ga4: { label: "Google Analytics 4", section: "search-console" },
  dataforseo: { label: "DataForSEO", section: "dataforseo" },
  rag: { label: "MOKS RAG", section: "rag-connection" },
  reddit: { label: "Reddit", section: "promotion" },
};

type Tests = Partial<Record<string, { ok: boolean; detail: string; at: string }>>;

/** The last test of every integration (keyed by its catalogue id, lib/integration-catalogue.ts). */
export async function readIntegrationTests(): Promise<Tests> {
  const db = await getDb();
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, TESTS_KEY));
  return (row?.value as Tests | undefined) ?? {};
}

/** Keep one integration's test result (never a credential: callers pass the check's own message). */
export async function saveIntegrationTest(id: string, result: { ok: boolean; detail: string }, actorId: string | null, now = new Date()) {
  const db = await getDb();
  const value = { ...(await readIntegrationTests()), [id]: { ...result, detail: result.detail.slice(0, 500), at: now.toISOString() } };
  await db
    .insert(schema.setting)
    .values({ key: TESTS_KEY, value, updatedBy: actorId })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value, updatedBy: actorId, updatedAt: new Date() } });
}

/** A check that never throws and never takes longer than `ms`. */
async function safe<T>(fn: () => Promise<T>, ms = 8_000): Promise<T | Error> {
  try {
    return await Promise.race([fn(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no answer within ${ms / 1000} s`)), ms))]);
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}

const iso = (v: string | Date | null | undefined) => (v ? new Date(v).toISOString() : null);

/** Every integration's state, read from what the site already knows (no paid request is made). */
export async function integrationStatuses(): Promise<IntegrationStatus[]> {
  const tests = await readIntegrationTests().catch(() => ({}) as Tests);
  const { getSeoSettings } = await import("../seo-intel/settings");
  const settings = await getSeoSettings();
  const db = await getDb();
  const flowSuccess = async (flow: string) => {
    const [r] = rowsOf<{ at: string | null }>(await db.execute(sql`select max(finished_at) as at from seo_flow_runs where flow_name = ${flow} and status = 'succeeded'`));
    return iso(r?.at ?? null);
  };

  const out: Omit<IntegrationStatus, "label" | "section" | "lastTest">[] = [];

  // All at once, each with its own time limit: one slow service never holds the page up for the others.
  const [llm, agent, x, google, dfs, rag, reddit] = await Promise.all([
    safe(async () => (await import("../llm/client")).checkLlm(), 5_000),
    safe(async () => (await import("../seo-agent/endpoint")).agentStatus(), 5_000),
    safe(async () => (await import("../seo-intel/x-topics")).xStatus(settings), 5_000),
    safe(async () => (await import("../seo-intel/queries")).integrationsView(), 5_000),
    safe(async () => (await import("../seo-intel/dataforseo")).dataForSeoStatus(settings), 5_000),
    safe(async () => (await import("../rag/sync")).ragStatus(), 5_000),
    safe(async () => (await import("../seo-intel/promotion/reddit")).redditState(), 5_000),
  ]);
  if (llm instanceof Error) out.push({ id: "litellm", state: "down", detail: llm.message, lastSuccessAt: null, testable: true });
  else if (!llm.configured) out.push({ id: "litellm", state: "not configured", detail: "LITELLM_BASE_URL and a key are not set in the deployment.", lastSuccessAt: null, testable: false });
  else out.push({ id: "litellm", state: llm.ok ? (llm.missing.length ? "degraded" : "ok") : "down", detail: llm.ok ? (llm.missing.length ? `Answers, but these aliases are not listed for the key: ${llm.missing.join(", ")}.` : `Answers with ${llm.aliases.length} alias${llm.aliases.length === 1 ? "" : "es"}${llm.latencyMs !== null ? ` in ${llm.latencyMs} ms` : ""}.`) : (llm.error ?? "Does not answer."), lastSuccessAt: llm.ok ? llm.checkedAt : null, testable: true });

  if (agent instanceof Error) out.push({ id: "seo-agent", state: "down", detail: agent.message, lastSuccessAt: null, testable: true });
  else out.push({ id: "seo-agent", state: agent.enabled ? "ok" : agent.url || agent.envUrl || agent.adminUrl ? "down" : "not configured", detail: agent.reason, lastSuccessAt: agent.enabled ? agent.checkedAt : null, testable: Boolean(agent.url || agent.envUrl || agent.adminUrl) });

  if (x instanceof Error) out.push({ id: "x-api", state: "down", detail: x.message, lastSuccessAt: null, testable: false });
  else {
    const last = x.lastRun;
    const failed = last && last.status === "failed";
    out.push({
      id: "x-api",
      state: !x.token ? "not configured" : failed ? "degraded" : "ok",
      detail: !x.token ? "No bearer token (Settings → Integrations → X API)." : `${x.enabled ? "X topic spikes on" : "X topic spikes off"}, ${x.topics} topic${x.topics === 1 ? "" : "s"}, ${x.used} request${x.used === 1 ? "" : "s"} this month${x.cap ? ` of ${x.cap}` : ""}.${failed && last?.error ? ` Last run failed: ${last.error}` : ""}`,
      lastSuccessAt: last && last.status !== "failed" ? iso(last.finished_at) : null,
      // Test = the capability probe (D-150): one request per endpoint, counted against the monthly cap.
      testable: Boolean(x.token),
    });
  }

  for (const p of ["gsc", "ga4"] as const) {
    if (google instanceof Error) {
      out.push({ id: p, state: "down", detail: google.message, lastSuccessAt: null, testable: false });
      continue;
    }
    const st = google.status[p];
    const state: IntegrationState = st.state === "ok" ? "ok" : st.state === "disconnected" ? "not configured" : st.state === "error" ? "down" : "degraded";
    out.push({ id: p, state, detail: st.message, lastSuccessAt: st.lastSuccessAt, testable: st.state !== "disconnected" });
  }

  if (dfs instanceof Error) out.push({ id: "dataforseo", state: "down", detail: dfs.message, lastSuccessAt: null, testable: false });
  else {
    const failed = dfs.lastRuns.find((r) => r.status === "failed");
    const lastOk = dfs.lastRuns.filter((r) => r.status !== "failed" && r.finished_at).map((r) => r.finished_at!).sort().at(-1) ?? null;
    out.push({
      id: "dataforseo",
      state: !dfs.credentials ? "not configured" : failed ? "degraded" : "ok",
      detail: !dfs.credentials ? "DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD are not set in the deployment." : `${dfs.enabled ? "On" : "Off"}; $${dfs.spentUsd} spent this month${dfs.budgetUsd ? ` of $${dfs.budgetUsd}` : ""}.${failed?.error ? ` Last failure (${failed.job_type}): ${failed.error}` : ""}`,
      lastSuccessAt: iso(lastOk),
      testable: dfs.credentials,
    });
  }

  if (rag instanceof Error) out.push({ id: "rag", state: "down", detail: rag.message, lastSuccessAt: null, testable: false });
  else out.push({ id: "rag", state: !rag.config ? "not configured" : rag.lastFailure && (!rag.lastDoneAt || rag.lastFailure.at > rag.lastDoneAt) ? "degraded" : "ok", detail: !rag.config ? "No rag-api token (Settings → Integrations → MOKS RAG)." : `${rag.config.url}, collection ${rag.config.collection}.${rag.lastFailure ? ` Last failure: ${rag.lastFailure.error}` : ""}`, lastSuccessAt: rag.lastDoneAt, testable: Boolean(rag.config) });

  if (reddit instanceof Error) out.push({ id: "reddit", state: "down", detail: reddit.message, lastSuccessAt: null, testable: false });
  else out.push({ id: "reddit", state: reddit.configured ? "ok" : "not configured", detail: reddit.configured ? `${reddit.threads} thread${reddit.threads === 1 ? "" : "s"} stored.` : "REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET are not set.", lastSuccessAt: iso(reddit.lastFetched), testable: reddit.configured });

  // The X check above is about the token; the flows' last success is a better "last worked" when the token is set.
  const xi = out.find((o) => o.id === "x-api");
  if (xi && xi.state !== "not configured" && !xi.lastSuccessAt) xi.lastSuccessAt = await flowSuccess("x_topic_spikes_flow").catch(() => null);

  return out.map((o) => ({ ...o, ...LABELS[o.id], lastTest: tests[o.id] ?? null }));
}

type TestDeps = { fetchImpl?: typeof fetch; env?: Record<string, string | undefined> };

/** Run one integration's live check now and keep the result. Never returns or logs a credential. */
export async function testIntegration(id: IntegrationId, actorId: string | null, deps: TestDeps = {}): Promise<{ ok: boolean; detail: string }> {
  const result = await runTest(id, deps).catch((e: unknown) => ({ ok: false, detail: e instanceof Error ? e.message : String(e) }));
  await saveIntegrationTest(id, result, actorId);
  log.info("integration tested", { operation: "editorial_integration_test", dependency: id, outcome: result.ok ? "ok" : "failed" });
  return result;
}

async function runTest(id: IntegrationId, deps: TestDeps): Promise<{ ok: boolean; detail: string }> {
  switch (id) {
    case "litellm": {
      const h = await (await import("../llm/client")).checkLlm({ fetchImpl: deps.fetchImpl });
      return { ok: h.ok && !h.missing.length, detail: h.ok ? (h.missing.length ? `Answers; missing aliases: ${h.missing.join(", ")}.` : `Answers with ${h.aliases.length} aliases.`) : (h.error ?? "Does not answer.") };
    }
    case "seo-agent": {
      const a = await (await import("../seo-agent/endpoint")).agentStatus({ fetchImpl: deps.fetchImpl }, { fresh: true });
      return { ok: a.enabled, detail: a.reason };
    }
    case "gsc":
    case "ga4": {
      const results = await (await import("../seo-intel/integrations")).testIntegrations({ fetchImpl: deps.fetchImpl });
      const r = results.find((x) => x.provider === id);
      return r ? { ok: r.ok, detail: r.message } : { ok: false, detail: "Not configured." };
    }
    case "dataforseo": {
      // Two free requests (nothing metered). The account endpoint proves the login works and shows the balance, but it
      // answers even for an account DataForSEO has not verified yet, whose every data request is refused (HTTP 403,
      // 40104). The API status endpoint is refused the same way, so it shows whether the jobs can buy anything.
      const { dfsCredentials, dfsRefusal } = await import("../seo-intel/dataforseo");
      const creds = dfsCredentials(deps.env);
      if (!creds) return { ok: false, detail: "DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD are not set." };
      const get = (path: string) =>
        (deps.fetchImpl ?? fetch)(`https://api.dataforseo.com/v3/${path}`, { headers: { Authorization: `Basic ${Buffer.from(`${creds.login}:${creds.password}`).toString("base64")}` }, signal: AbortSignal.timeout(10_000) });
      const res = await get("appendix/user_data");
      const body = (await res.json().catch(() => null)) as { status_code?: number; tasks?: { result?: { money?: { balance?: number } }[] }[] } | null;
      if (!res.ok) return { ok: false, detail: dfsRefusal(res.status, body).message };
      if (body?.status_code !== 20000) return { ok: false, detail: `DataForSEO status ${body?.status_code ?? "unknown"}.` };
      const balance = body.tasks?.[0]?.result?.[0]?.money?.balance;
      const login = `Login works${typeof balance === "number" ? `; balance $${balance.toFixed(2)}` : ""}`;
      const probe = await get("appendix/status");
      const probeBody = (await probe.json().catch(() => null)) as { status_code?: number } | null;
      if (!probe.ok || probeBody?.status_code !== 20000) return { ok: false, detail: `${login}, but data requests are refused: ${dfsRefusal(probe.status, probeBody).message}` };
      return { ok: true, detail: `${login}; data requests are accepted.` };
    }
    case "rag": {
      const { currentRagConfig } = await import("../rag/sync");
      const cfg = await currentRagConfig();
      if (!cfg) return { ok: false, detail: "No rag-api token is set." };
      const models = await (await import("../rag/client")).mlModels(cfg, deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {});
      return { ok: true, detail: `rag-api answers with the token (${Object.keys(models ?? {}).length ? "models listed" : "no models listed"}).` };
    }
    case "reddit": {
      const r = await (await import("../seo-intel/promotion/reddit")).testReddit(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {});
      return { ok: r.ok, detail: r.message };
    }
    case "x-api": {
      // Which endpoints this account may call (four requests, counted against X's monthly cap).
      const { xToken } = await import("../seo-intel/x-topics");
      const env = deps.env ?? (await (await import("../runtime-settings")).effectiveEnv({ fresh: true }));
      const token = xToken(env);
      if (!token) return { ok: false, detail: "No X bearer token is set." };
      const { probeXCapabilities } = await import("./x-api");
      const { X_ENDPOINT_LABELS } = await import("./discovery-policy");
      const caps = await probeXCapabilities(token, { fetchImpl: deps.fetchImpl });
      const entries = Object.entries(caps.endpoints);
      const open = entries.filter(([, c]) => c?.state === "available" || c?.state === "rate_limited").map(([k]) => X_ENDPOINT_LABELS[k as keyof typeof X_ENDPOINT_LABELS].split(" (")[0]);
      const refused = entries.find(([, c]) => c?.state === "unauthorized");
      return refused ? { ok: false, detail: refused[1]!.detail } : { ok: open.length > 0, detail: open.length ? `Open to this account: ${open.join(", ")}. Others: ${entries.filter(([, c]) => !(c?.state === "available" || c?.state === "rate_limited")).map(([k, c]) => `${k} ${c?.state}`).join(", ") || "none"}.` : "No discovery endpoint is open to this account." };
    }
  }
}
