import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { onInvalidate } from "./cache-bus";
import { AVAILABLE_INTEGRATIONS, integrationDef } from "./integration-catalogue";
import { log } from "./log";

/**
 * The state of every integration in the directory (Settings → Integrations, D-154), built only from what the site
 * already knows: the editorial service checks (lib/editorial/integrations.ts: LiteLLM, SEO agent, X, Search Console,
 * GA4, DataForSEO, MOKS RAG, Reddit), the saved settings, the deployment's environment and the records a service
 * leaves behind (a sync, a booking, a fetched feed). No paid request is made to draw it, nothing here returns a
 * credential, and an integration the site cannot use is never given a state (it is "unavailable" in the catalogue).
 *
 * "configured" means set up but not checked live (there is no free check, or it has not been tested); "ok" means it
 * answered or worked recently. A live test, where a check exists, is `testDirectoryIntegration`; its result is kept
 * with the editorial tests (one setting) and shown as the last check.
 */

export type HealthState = "ok" | "configured" | "degraded" | "down" | "not configured" | "off" | "no check";

export type IntegrationHealth = {
  id: string;
  state: HealthState;
  /** One line on what is set up, or what is missing. Never a credential. */
  detail: string;
  /** When it last did its job (a sync, a delivery, a check), when known. */
  lastSuccessAt: string | null;
  lastTest: { ok: boolean; detail: string; at: string } | null;
  /** Whether Test can run a live check now. */
  testable: boolean;
  /** Short facts for its card: the property, the bucket, the sender… */
  facts?: { label: string; value: string }[];
};

/** How each state is named on the page (components/admin/ui.tsx has a tone for each). */
export const HEALTH_LABEL: Record<HealthState, string> = {
  ok: "connected",
  configured: "configured",
  degraded: "needs attention",
  down: "not working",
  "not configured": "not configured",
  off: "off",
  "no check": "no live check",
};

/** Ids whose live test is one of the editorial checks (lib/editorial/integrations.ts). */
const EDITORIAL = ["litellm", "seo-agent", "x-api", "gsc", "ga4", "dataforseo", "rag", "reddit"] as const;
type EditorialId = (typeof EDITORIAL)[number];
const isEditorial = (id: string): id is EditorialId => (EDITORIAL as readonly string[]).includes(id);

/** Ids with a live test outside the editorial checks. Email is tested by sending a message (Email & notifications). */
export const DIRECTORY_TESTS = ["cloudflare", "media-storage", "github", "practice-executor"] as const;
export const TESTABLE_INTEGRATIONS = [...EDITORIAL, ...DIRECTORY_TESTS] as const;
export type TestableIntegration = (typeof TESTABLE_INTEGRATIONS)[number];

/** A check that never throws and never takes longer than `ms`. */
async function safe<T>(fn: () => Promise<T>, ms = 6_000): Promise<T | Error> {
  try {
    return await Promise.race([fn(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no answer within ${ms / 1000} s`)), ms))]);
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}

const iso = (v: string | Date | null | undefined) => (v ? new Date(v).toISOString() : null);
const set = (v: string | undefined) => Boolean(v?.trim());

type Ctx = { env: Record<string, string | undefined>; tests: Record<string, { ok: boolean; detail: string; at: string } | undefined> };
type Partial0 = Omit<IntegrationHealth, "id" | "lastTest">;

const notConfigured = (detail: string): Partial0 => ({ state: "not configured", detail, lastSuccessAt: null, testable: false });

/** The non-editorial integrations, each from what is stored or set (cheap: no network unless noted). */
const CHECKS: Record<string, (c: Ctx) => Promise<Partial0>> = {
  // KAN-188 settings in the admin (D-435): these say whether a credential is saved, never its value, and test nothing.
  async linkedin({ env }) {
    const { distributionConfig } = await import("./distribution/config");
    const live = distributionConfig(env).liveAdapters;
    const accounts = [set(env.LINKEDIN_ACCESS_TOKEN) && set(env.LINKEDIN_AUTHOR_URN) ? "LinkedIn" : null, set(env.X_USER_ACCESS_TOKEN) ? "X" : null, set(env.GITHUB_CROSSLINK_TOKEN) && set(env.GITHUB_CROSSLINK_REPO) ? "GitHub" : null].filter(Boolean);
    if (!accounts.length) return notConfigured(`No account set up.${live ? "" : " Outside delivery is off."}`);
    return { state: live ? "configured" : "off", detail: `${accounts.join(", ")} set up. Outside delivery is ${live ? "on: each post still needs an admin's approval" : "off: nothing is sent"}.`, lastSuccessAt: null, testable: false };
  },
  async "bing-webmaster"({ env }) {
    return set(env.BING_WEBMASTER_API_KEY) ? { state: "configured", detail: "API key set.", lastSuccessAt: null, testable: false } : notConfigured("No API key: approved URLs go to IndexNow only.");
  },
  async "lab-github"({ env }) {
    if (!set(env.LAB_PUBLISH_GITHUB_TOKEN)) return notConfigured("No token: approved experiment code is not published.");
    const paused = env.LAB_PUBLISH?.trim().toLowerCase() === "off";
    return { state: paused ? "off" : "configured", detail: `Token set${set(env.LAB_PUBLISH_REPO) ? ` for ${env.LAB_PUBLISH_REPO!.trim()}` : ""}.${paused ? " Publishing is paused." : ""}`, lastSuccessAt: null, testable: false };
  },
  async alertmanager({ env }) {
    return set(env.ALERTMANAGER_WEBHOOK_TOKEN) ? { state: "configured", detail: "Webhook token set.", lastSuccessAt: null, testable: false } : notConfigured("No webhook token: alerts from Alertmanager are refused.");
  },
  async adsense({ env }) {
    const { DEFAULT_ADSENSE_CLIENT_ID } = await import("@/config/integrations");
    const raw = env.ADSENSE_CLIENT_ID?.trim() || DEFAULT_ADSENSE_CLIENT_ID;
    if (!raw || raw === "off") return { state: "off", detail: raw === "off" ? "Switched off (publisher ID “off”)." : "No publisher ID.", lastSuccessAt: null, testable: false };
    const slots = [env.ADSENSE_SLOT_ARTICLE_END, env.ADSENSE_SLOT_LISTING].filter(set).length;
    return { state: "configured", detail: `Publisher ${raw}${env.ADSENSE_CLIENT_ID?.trim() ? "" : " (the site's default)"}; ${slots} ad slot${slots === 1 ? "" : "s"}; ads.txt ${set(env.ADS_TXT) ? "set" : "not set"}. Ads load in production only.`, lastSuccessAt: null, testable: false };
  },
  async rrm({ env }) {
    const { integrations } = await import("@/config/integrations");
    const rr = integrations(env, true).readerRevenue;
    return rr ? { state: "configured", detail: `Product ${rr.productId}. Loads in production only.`, lastSuccessAt: null, testable: false } : notConfigured("No Reader Revenue Manager product ID.");
  },
  async pagespeed({ env }) {
    const { getSeoSettings } = await import("./seo-intel/settings");
    const on = (await getSeoSettings()).google.pageSpeed.enabled;
    const key = set(env.PAGESPEED_API_KEY);
    if (!key && !on) return notConfigured("Off, and no API key (PAGESPEED_API_KEY).");
    if (!on) return { state: "off", detail: "API key set; switched off in Google properties.", lastSuccessAt: null, testable: false };
    return { state: key ? "configured" : "degraded", detail: key ? "On, with an API key." : "On, but without an API key: Google's anonymous quota applies.", lastSuccessAt: null, testable: false };
  },
  async embeddings() {
    const { moduleState } = await import("./modules");
    const agent = await moduleState("seo-agent").catch(() => null);
    if (!agent?.installed) return notConfigured("Needs the SEO agent.");
    return { state: "no check", detail: "Set in the SEO agent's own settings; the site does not check it.", lastSuccessAt: null, testable: false };
  },
  async github({ env, tests }) {
    const { repoSummary } = await import("./crewai/bundle/repo");
    const r = await repoSummary(env);
    if (!r.repo) return notConfigured("No repository.");
    if (!r.hasToken) return { state: "degraded", detail: `${r.repo} (${r.branch}), but no token.`, lastSuccessAt: null, testable: false, facts: [{ label: "Repository", value: `${r.repo} · ${r.branch} · ${r.path || "/"}` }] };
    const t = tests.github;
    return {
      state: t ? (t.ok ? "ok" : "down") : "configured",
      detail: `${r.repo}, branch ${r.branch}, ${r.mode === "pull_request" ? "changes as pull requests" : "changes as commits"}; token ${r.tokenSource === "env" ? "from the deployment" : "saved here"}.`,
      lastSuccessAt: t?.ok ? t.at : null,
      testable: true,
      facts: [{ label: "Repository", value: `${r.repo} · ${r.branch} · ${r.path || "/"}` }],
    };
  },
  async mcp() {
    const { mcpEnabled } = await import("./seo-agent/endpoint");
    const [admin, pub] = await Promise.all([mcpEnabled("admin").catch(() => false), mcpEnabled("public").catch(() => false)]);
    return { state: admin || pub ? "ok" : "off", detail: `Admin server ${admin ? "on" : "off"}, public server ${pub ? "on" : "off"}.`, lastSuccessAt: null, testable: false };
  },
  async "content-sources"() {
    const db = await getDb();
    const [r] = rowsOf<{ total: number; enabled: number; failing: number; last: string | null }>(
      await db.execute(sql`select count(*)::int as total, count(*) filter (where enabled)::int as enabled, count(*) filter (where enabled and consecutive_errors > 0)::int as failing, max(last_success_at)::text as last from news_sources where deleted_at is null`),
    );
    const total = Number(r?.total ?? 0);
    const enabled = Number(r?.enabled ?? 0);
    const failing = Number(r?.failing ?? 0);
    if (total === 0) return notConfigured("No content sources yet.");
    if (enabled === 0) return { state: "off", detail: `${total} source${total === 1 ? "" : "s"}, none switched on.`, lastSuccessAt: iso(r?.last), testable: false };
    return { state: failing ? "degraded" : "ok", detail: `${enabled} of ${total} source${total === 1 ? "" : "s"} on${failing ? `; ${failing} failing on the last fetch` : ""}.`, lastSuccessAt: iso(r?.last), testable: false };
  },
  async calendars() {
    const { listConnections } = await import("./calendars/store");
    const all = await listConnections();
    if (all.length === 0) return notConfigured("No calendar connected: the dates stay with each item.");
    const active = all.find((c) => c.active && c.calendarId);
    const name = active ? `${active.calendarName ?? active.label} (${active.providerLabel})` : null;
    const facts = [{ label: "Connected", value: `${all.length} calendar${all.length === 1 ? "" : "s"}` }];
    if (!active) return { state: "configured", detail: `${all.length} connected, none in use for the editorial dates.`, lastSuccessAt: null, testable: false, facts };
    if (active.lastSyncError) return { state: "degraded", detail: `${name} in use; the last sync failed: ${active.lastSyncError}`.slice(0, 300), lastSuccessAt: null, testable: false, facts };
    return { state: active.lastSyncAt ? "ok" : "configured", detail: `${name} in use${active.lastSyncAt ? "" : "; not synced yet"}.`, lastSuccessAt: active.lastSyncAt, testable: false, facts };
  },
  async cloudflare({ env, tests }) {
    const { cloudflareConfig } = await import("./cloudflare");
    const cfg = await cloudflareConfig(env);
    if (!cfg) return notConfigured(set(env.CLOUDFLARE_ZONE_ID) || set(env.CLOUDFLARE_API_TOKEN) ? "Needs both a zone ID and an API token." : "No zone ID or API token.");
    const t = tests.cloudflare;
    return { state: t ? (t.ok ? "ok" : "down") : "configured", detail: `Zone ${cfg.zoneId.slice(0, 6)}…; purging: ${env.CLOUDFLARE_PURGE_ON_PUBLISH?.trim() || "related"}.`, lastSuccessAt: t?.ok ? t.at : null, testable: true };
  },
  async "media-storage"({ tests }) {
    const { storageSummary, PROVIDER_LABEL } = await import("./storage");
    const s = await storageSummary();
    if (!s) return notConfigured("No bucket: uploads are disabled.");
    const facts = [
      { label: "Provider", value: `${PROVIDER_LABEL[s.provider]}${s.source === "env" ? " (from the deployment)" : ""}` },
      { label: "Bucket", value: s.bucket },
      { label: "Public URL", value: s.publicBaseUrl || "served through the site" },
    ];
    const t = tests["media-storage"];
    if (t && !t.ok) return { state: "down", detail: `The last check failed: ${t.detail}`, lastSuccessAt: s.verifiedAt ?? null, testable: true, facts };
    return { state: s.verifiedAt ? "ok" : "degraded", detail: s.verifiedAt ? "Verified when saved; uploads are on." : "Saved but not verified: uploads stay off until a save passes the connection test.", lastSuccessAt: (t?.ok ? t.at : null) ?? s.verifiedAt ?? null, testable: true, facts };
  },
  async "cloudflare-stream"(c) {
    return videoState(c, "cloudflare-stream");
  },
  async mux(c) {
    return videoState(c, "mux");
  },
  async "bunny-stream"(c) {
    return videoState(c, "bunny-stream");
  },
  async email() {
    const { emailSummary, providerLabels } = await import("./mail");
    const e = await emailSummary();
    if (e.active === "disabled") {
      return e.envFallback ? { state: "configured", detail: "SMTP from the deployment (SMTP_URL); no provider saved here.", lastSuccessAt: null, testable: false } : notConfigured("No provider: no email is sent.");
    }
    const p = e.providers[e.active];
    const from = String(p.fields.fromEmail ?? "");
    const facts = [
      { label: "Provider", value: providerLabels[e.active] },
      { label: "From", value: [String(p.fields.fromName ?? ""), from ? `<${from}>` : ""].filter(Boolean).join(" ") || "not set" },
      ...(p.fields.replyTo ? [{ label: "Reply-to", value: String(p.fields.replyTo) }] : []),
    ];
    if (!p.configured) return { state: "degraded", detail: `${providerLabels[e.active]} is chosen but not saved.`, lastSuccessAt: null, testable: false, facts };
    if (p.lastError) return { state: "down", detail: `The last test failed: ${p.lastError}`, lastSuccessAt: null, testable: false, facts };
    return { state: p.testedAt ? "ok" : "configured", detail: p.testedAt ? `${providerLabels[e.active]}; a test message went out.` : `${providerLabels[e.active]}; not tested yet (Email & notifications → Test message).`, lastSuccessAt: p.testedAt, testable: false, facts };
  },
  async mailchimp({ env }) {
    const { mailchimpConfig, newsletterSettings } = await import("./follow/config");
    const cfg = mailchimpConfig(env);
    if (!cfg) return set(env.MAILCHIMP_API_KEY) || set(env.MAILCHIMP_AUDIENCE_ID) ? { state: "degraded", detail: "Needs both a valid API key and an audience ID.", lastSuccessAt: null, testable: false } : notConfigured("No API key or audience.");
    const n = newsletterSettings(env, "");
    const facts = [
      { label: "Data centre", value: cfg.dataCenter },
      { label: "Signup box", value: n.signup ? "on" : "off" },
      { label: "New posts", value: n.campaigns === "send" ? "campaign sent" : n.campaigns === "draft" ? "draft campaign" : "nothing" },
    ];
    const db = await getDb();
    const [r] = rowsOf<{ last: string | null }>(await db.execute(sql`select max(done_at)::text as last from post_announcement where email_status in ('draft', 'sent')`));
    return { state: "configured", detail: n.campaigns !== "off" && !n.replyTo ? "Set; campaigns need a reply-to address (Newsletter)." : "API key and audience set.", lastSuccessAt: iso(r?.last), testable: false, facts };
  },
  async razorpay({ env }) {
    const { razorpayKeys } = await import("./razorpay");
    const k = razorpayKeys(env);
    if (!k.keyId && !k.keySecret) return notConfigured("No API keys.");
    const mode = k.keyId.startsWith("rzp_live_") ? "live" : k.keyId.startsWith("rzp_test_") ? "test" : "unknown";
    const facts = [{ label: "Mode", value: mode === "unknown" ? "key ID not recognised" : `${mode} keys` }];
    if (!k.keyId || !k.keySecret) return { state: "degraded", detail: "Needs both a key ID and a key secret.", lastSuccessAt: null, testable: false, facts };
    if (!k.webhookSecret) return { state: "degraded", detail: "Keys set; the webhook secret is not, so Razorpay's notifications are refused.", lastSuccessAt: null, testable: false, facts };
    return { state: "configured", detail: `Keys (${mode}) and webhook secret set.`, lastSuccessAt: null, testable: false, facts };
  },
  async calcom({ env }) {
    if (!set(env.CAL_WEBHOOK_SECRET)) return notConfigured("No webhook secret: Cal.com's notifications are refused.");
    const db = await getDb();
    const [r] = rowsOf<{ last: string | null; n: number }>(await db.execute(sql`select max(updated_at)::text as last, count(*)::int as n from cal_booking`));
    const n = Number(r?.n ?? 0);
    return { state: n ? "ok" : "configured", detail: n ? `${n} booking${n === 1 ? "" : "s"} received.` : "Webhook secret set; no booking received yet.", lastSuccessAt: iso(r?.last), testable: false };
  },
  async "practice-executor"({ env, tests }) {
    const { executorEnv } = await import("./practice/settings");
    if (!executorEnv(env)) return notConfigured("PRACTICE_EXECUTOR_URL and PRACTICE_EXECUTOR_TOKEN are not set in the deployment.");
    const t = tests["practice-executor"];
    return { state: t ? (t.ok ? "ok" : "down") : "configured", detail: t ? t.detail : "Set in the deployment; not tested yet.", lastSuccessAt: t?.ok ? t.at : null, testable: true };
  },
  async "google-sign-in"() {
    return socialState("google");
  },
  async "github-sign-in"() {
    return socialState("github");
  },
  async turnstile({ env }) {
    const site = set(env.TURNSTILE_SITE_KEY);
    const secret = set(env.TURNSTILE_SECRET_KEY);
    if (!site && !secret) return notConfigured("No keys: forms are not protected.");
    if (!site || !secret) return { state: "degraded", detail: "Needs both the site key and the secret key.", lastSuccessAt: null, testable: false };
    return { state: "configured", detail: "Site key and secret key set. Wrong keys block sign-in: check in a private window after a change.", lastSuccessAt: null, testable: false };
  },
};

async function videoState({ env }: Ctx, id: "cloudflare-stream" | "mux" | "bunny-stream"): Promise<Partial0> {
  const { destinationStates } = await import("./video-destinations");
  const d = destinationStates(env, true).find((x) => x.id === id)!;
  const all = { "cloudflare-stream": 3, mux: 2, "bunny-stream": 2 }[id];
  if (d.missing.length === all) return notConfigured("No credentials.");
  if (d.missing.length) return { state: "degraded", detail: `Missing: ${d.missing.join(", ")}.`, lastSuccessAt: null, testable: false };
  return d.enabled ? { state: "configured", detail: "Credentials set; offered to authors.", lastSuccessAt: null, testable: false } : { state: "off", detail: "Credentials set; not offered to authors (Media & storage → Video destinations).", lastSuccessAt: null, testable: false };
}

async function socialState(provider: "google" | "github"): Promise<Partial0> {
  const { socialSummary } = await import("./integrations");
  const s = (await socialSummary()).find((x) => x.provider === provider);
  if (!s || s.source === "none") return notConfigured("No OAuth app.");
  const where = s.source === "env" ? "from the deployment" : "saved here";
  if (!s.enabled) return { state: "off", detail: `OAuth app ${where}; sign-in with it is off.`, lastSuccessAt: null, testable: false };
  return { state: "configured", detail: `On; OAuth app ${where}.`, lastSuccessAt: null, testable: false };
}

// --- Short memo: switching sections should not re-run every check ---------------------------------------------------

const TTL_MS = 15_000;
const g = globalThis as unknown as { __integrationHealth?: Map<string, { at: number; value: IntegrationHealth }> };
const memo = (g.__integrationHealth ??= new Map());
// A saved runtime setting or sign-in provider (the same invalidation the settings use) shows at once.
onInvalidate("integrations", () => memo.clear());

/** Forget the memo (after a test or a save that changes a connection). */
export function forgetIntegrationHealth(id?: string) {
  if (id) memo.delete(id);
  else memo.clear();
}

/**
 * The health of the given integrations (default: every available one), in catalogue order. Each check has its own
 * time limit, so one slow service never holds the page up; a check that fails says so in its row.
 */
export async function integrationHealth(ids?: readonly string[], opts: { fresh?: boolean } = {}): Promise<IntegrationHealth[]> {
  const wanted = (ids ?? AVAILABLE_INTEGRATIONS.map((i) => i.id)).filter((id) => {
    const def = integrationDef(id);
    return def && !def.unavailable;
  });
  const now = Date.now();
  const missing = wanted.filter((id) => opts.fresh || !memo.has(id) || now - memo.get(id)!.at > TTL_MS);
  if (missing.length) {
    const [{ effectiveEnv }, editorial] = await Promise.all([import("./runtime-settings"), import("./editorial/integrations")]);
    const [env, tests] = await Promise.all([effectiveEnv(), editorial.readIntegrationTests().catch(() => ({}) as Ctx["tests"])]);
    const ctx: Ctx = { env, tests };
    const fromEditorial = missing.some(isEditorial) ? await safe(() => editorial.integrationStatuses(), 9_000) : null;
    const results = await Promise.all(
      missing.map(async (id): Promise<IntegrationHealth> => {
        if (isEditorial(id)) {
          if (fromEditorial instanceof Error || !fromEditorial) return { id, state: "down", detail: fromEditorial instanceof Error ? fromEditorial.message : "Not checked.", lastSuccessAt: null, lastTest: tests[id] ?? null, testable: false };
          const r = fromEditorial.find((x) => x.id === id)!;
          const extra = id === "ga4" ? [{ label: "Measurement tag", value: env.GA4_MEASUREMENT_ID?.trim() || "not set" }] : undefined;
          return { id, state: r.state, detail: r.detail, lastSuccessAt: r.lastSuccessAt, lastTest: r.lastTest, testable: r.testable, ...(extra ? { facts: extra } : {}) };
        }
        const check = CHECKS[id];
        if (!check) return { id, state: "no check", detail: "No status is kept for it.", lastSuccessAt: null, lastTest: tests[id] ?? null, testable: false };
        const r = await safe(() => check(ctx));
        if (r instanceof Error) {
          log.warn("integration status failed", { operation: "integration_health", dependency: id, err: r });
          return { id, state: "down", detail: `Its status could not be read: ${r.message}`, lastSuccessAt: null, lastTest: tests[id] ?? null, testable: false };
        }
        return { id, ...r, lastTest: tests[id] ?? null };
      }),
    );
    for (const r of results) memo.set(r.id, { at: now, value: r });
  }
  return wanted.map((id) => memo.get(id)!.value);
}

type TestDeps = { fetchImpl?: typeof fetch };

/** Run one integration's live check now and keep the result. Never returns or logs a credential. */
export async function testDirectoryIntegration(id: TestableIntegration, actorId: string | null, deps: TestDeps = {}): Promise<{ ok: boolean; detail: string }> {
  const editorial = await import("./editorial/integrations");
  forgetIntegrationHealth(id);
  if (isEditorial(id)) return editorial.testIntegration(id, actorId, deps);
  const result = await runDirectoryTest(id, deps).catch((e: unknown) => ({ ok: false, detail: e instanceof Error ? e.message : String(e) }));
  await editorial.saveIntegrationTest(id, result, actorId);
  forgetIntegrationHealth(id);
  log.info("integration tested", { operation: "integration_test", dependency: id, outcome: result.ok ? "ok" : "failed" });
  return result;
}

async function runDirectoryTest(id: (typeof DIRECTORY_TESTS)[number], deps: TestDeps): Promise<{ ok: boolean; detail: string }> {
  switch (id) {
    case "cloudflare": {
      const { cloudflareConfig, checkCloudflare } = await import("./cloudflare");
      const cfg = await cloudflareConfig();
      if (!cfg) return { ok: false, detail: "No zone ID and API token are set." };
      const c = await checkCloudflare(cfg, deps.fetchImpl ? (url, init) => deps.fetchImpl!(url, init) : undefined);
      return { ok: c.ok, detail: `${c.message}${c.zone?.plan ? ` Plan: ${c.zone.plan}.` : ""}` };
    }
    case "media-storage": {
      const { checkStorage } = await import("./storage");
      const c = await checkStorage();
      return { ok: c.status === "ok", detail: c.detail };
    }
    case "github": {
      const { testRepo } = await import("./crewai/bundle/repo");
      const r = await testRepo(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {});
      return { ok: true, detail: `Read ${r.files} file${r.files === 1 ? "" : "s"} at ${r.commit.slice(0, 7)}; ${r.canPush ? "the token may push" : "the token may not push (read only)"}.` };
    }
    case "practice-executor": {
      const { executorStatus } = await import("./practice/executor-client");
      const s = await executorStatus(deps.fetchImpl);
      return { ok: true, detail: `Answers: ${s.queued} queued, ${s.running} running, backend ${s.backend}.` };
    }
  }
}
