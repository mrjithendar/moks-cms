import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests } from "@/db";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * Settings → Integrations is the one home of every connection to an outside service (owner brief 2026-12-04, D-154):
 * credentials are entered only there, the other categories refer to the connections they use, the directory lists
 * every integration with a state built from real checks (never a made-up "connected"), and nothing returns a secret.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/admin/settings",
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  },
  notFound: () => {
    throw Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  },
}));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
const admin: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
vi.mock("@/lib/session", () => ({ getSessionUser: async () => admin, requireRole: async () => admin, requireUser: async () => admin }));
vi.mock("@/lib/modules", async (orig) => ({
  ...(await orig<typeof import("@/lib/modules")>()),
  moduleState: async () => ({ id: "seo-agent", label: "SEO agent", installed: true, available: false, version: null, reason: "Not reachable in tests.", menuGroups: ["ai"], setupHref: "" }),
}));

const areas = await import("@/lib/settings-areas");
const catalogue = await import("@/lib/integration-catalogue");

const SECRETS = {
  CLOUDFLARE_ZONE_ID: "0123456789abcdef0123456789abcdef",
  CLOUDFLARE_API_TOKEN: "cf-token-secret-value-0123456789",
  RAZORPAY_KEY_ID: "rzp_test_ABCDEFGHIJKL",
  RAZORPAY_KEY_SECRET: "razorpaysecretvalue0123",
  TURNSTILE_SITE_KEY: "0x4AAAAAAAsitekey",
  TURNSTILE_SECRET_KEY: "0x4AAAAAAAturnstile-secret-value",
  MUX_TOKEN_SECRET: "mux-secret-value-0123456789abcdef",
};
const UNSET = ["LITELLM_BASE_URL", "LITELLM_API_KEY", "SEO_AGENT_URL", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD", "RAG_BEARER_TOKEN", "REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET", "X_BEARER_TOKEN", "GOOGLE_SEO_SERVICE_ACCOUNT_JSON", "PRACTICE_EXECUTOR_URL", "PRACTICE_EXECUTOR_TOKEN", "CAL_WEBHOOK_SECRET", "RAZORPAY_WEBHOOK_SECRET", "MUX_TOKEN_ID", "R2_ACCOUNT_ID", "R2_BUCKET", "S3_BUCKET", "SMTP_URL", "PAGESPEED_API_KEY"];

describe("the catalogue (lib/integration-catalogue.ts)", () => {
  it("lists each integration once, in a group of Settings → Integrations, configured from sections that exist", () => {
    const ids = catalogue.INTEGRATIONS_CATALOGUE.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    const groups = areas.SETTINGS_SUBGROUPS.integrations.map((g) => g.id) as string[];
    for (const i of catalogue.INTEGRATIONS_CATALOGUE) {
      expect(groups, i.id).toContain(i.group);
      expect(catalogue.INTEGRATION_GROUP_INFO[i.group], i.id).toBeTruthy();
      for (const l of i.configure) if ("section" in l) expect(areas.settingsSection(l.section), `${i.id} → ${l.section}`).toBeDefined();
      if (i.unavailable) expect(i.configure, i.id).toEqual([]);
      else expect(i.configure.length, i.id).toBeGreaterThan(0);
    }
    // The ones the brief names that the site cannot use are listed as unavailable, never as connections.
    for (const id of ["gtm", "bedrock", "news-api", "web-search"]) expect(catalogue.integrationDef(id)?.unavailable, id).toBeTruthy();
    // LinkedIn posts through Distribution since KAN-224; its accounts and switches are in Integrations (D-435).
    for (const id of ["linkedin", "bing-webmaster", "lab-github", "alertmanager"]) expect(catalogue.integrationDef(id)?.unavailable, id).toBeUndefined();
    for (const id of ["gsc", "ga4", "x-api", "litellm", "seo-agent", "rag", "cloudflare", "media-storage", "email", "razorpay", "calcom"]) expect(catalogue.integrationDef(id)?.unavailable, id).toBeUndefined();
  });

  it("configures every integration whose credential can be saved in the admin in a section of Integrations", () => {
    for (const i of catalogue.AVAILABLE_INTEGRATIONS) {
      const first = i.configure[0]!;
      if (!/saved here/.test(i.credentials)) continue;
      expect("section" in first && areas.settingsSection(first.section)?.category, i.id).toBe("integrations");
    }
  });

  it("refers each category only to known integrations, and Editorial calendar and AI & SEO to theirs", () => {
    for (const [cat, ids] of Object.entries(catalogue.CATEGORY_INTEGRATIONS)) {
      expect(areas.settingsCategory(cat), cat).toBeDefined();
      for (const id of ids!) expect(catalogue.integrationDef(id)?.unavailable, `${cat} → ${id}`).toBeUndefined();
    }
    expect(catalogue.CATEGORY_INTEGRATIONS.editorial).toEqual(expect.arrayContaining(["x-api", "gsc", "ga4", "litellm", "seo-agent", "content-sources"]));
    expect(catalogue.CATEGORY_INTEGRATIONS["ai-seo"]).toEqual(expect.arrayContaining(["litellm", "seo-agent", "rag", "gsc", "ga4"]));
    expect(catalogue.categoriesUsing("razorpay")).toEqual(["payments"]);
  });
});

describe("one home for every credential", () => {
  it("puts every runtime setting that holds a secret in a section of Integrations", async () => {
    const { GROUPS } = await import("@/lib/runtime-settings");
    const withSecrets = GROUPS.filter((g) => g.fields.some((f) => f.type === "secret"));
    expect(withSecrets.length).toBeGreaterThan(5);
    for (const g of withSecrets) expect(areas.settingsSection(g.id)?.category, g.id).toBe("integrations");
  });

  it("puts the other credential forms (sign-in apps, email, storage, GitHub, embeddings) in Integrations too", () => {
    for (const id of ["social", "email", "media-storage", "crewai-repository", "embeddings", "seo-agent", "llm"]) expect(areas.settingsSection(id)?.category, id).toBe("integrations");
  });

  it("splits a group that mixed a credential with a policy into two, keeping every environment name", async () => {
    const { GROUPS } = await import("@/lib/runtime-settings");
    const envs = (id: string) => GROUPS.find((g) => g.id === id)!.fields.map((f) => f.env);
    expect(envs("cloudflare")).toEqual(["CLOUDFLARE_ZONE_ID", "CLOUDFLARE_API_TOKEN"]);
    expect(envs("cloudflare-purge")).toEqual(["CLOUDFLARE_PURGE_ON_PUBLISH"]);
    expect(envs("video-destinations")).toEqual(["VIDEO_DEST_R2_DISABLED", "CF_STREAM_ENABLED", "MUX_ENABLED", "BUNNY_STREAM_ENABLED"]);
    expect(envs("rag")).toEqual(["RAG_COLLECTION"]);
    expect(envs("rag-connection")).toEqual(["RAG_API_URL", "RAG_BEARER_TOKEN", "RAG_SERVICE_NAME"]);
    // No field is in two groups, so saving one group never clears another's value.
    const all = GROUPS.flatMap((g) => g.fields.map((f) => f.env));
    expect(new Set(all).size).toBe(all.length);
    expect(areas.settingsSection("cloudflare-purge")?.category).toBe("system");
    expect(areas.settingsSection("video-destinations")?.category).toBe("storage");
    expect(areas.settingsSection("rag")?.category).toBe("ai-seo");
  });
});

describe("states, tests and pages", () => {
  const env = { ...process.env };
  type PageFn = (props: { params: Promise<{ category: string }>; searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
  const page = async (category: string, section?: string) => {
    const query = Promise.resolve<Record<string, string>>(section ? { section } : {});
    // The content settings are drawn by Editorial settings (D-164), on the page that holds the section (D-319).
    if (areas.settingsKeptInCalendar(category as Parameters<typeof areas.settingsKeptInCalendar>[0])) {
      const sub = section ? areas.settingsHref(section).split("?")[0]!.replace(areas.CALENDAR_SETTINGS_PATH, "") : "";
      const mod =
        sub === "/discovery"
          ? await import("@/app/admin/(growth)/calendar/settings/discovery/page")
          : sub === "/writing"
            ? await import("@/app/admin/(growth)/calendar/settings/writing/page")
            : sub === "/publishing"
              ? await import("@/app/admin/(growth)/calendar/settings/publishing/page")
              : await import("@/app/admin/(growth)/calendar/settings/page");
      const Calendar = mod.default as unknown as (p: { searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
      return renderToStaticMarkup(await Calendar({ searchParams: query }));
    }
    // A section on one of its category's pages of their own (D-317: AI & SEO's) is drawn there.
    const part = section ? areas.settingsPartOf(areas.settingsSection(section)!) : undefined;
    if (part) {
      const Part = (await import("@/app/admin/settings/[category]/[part]/page")).default as unknown as (p: { params: Promise<{ category: string; part: string }>; searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
      return renderToStaticMarkup(await Part({ params: Promise.resolve({ category, part: part.id }), searchParams: query }));
    }
    const Page = (await import("@/app/admin/settings/[category]/page")).default as unknown as PageFn;
    return renderToStaticMarkup(await Page({ params: Promise.resolve({ category }), searchParams: query }));
  };

  beforeAll(async () => {
    const db = await freshDb();
    await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  });
  beforeEach(async () => {
    for (const k of UNSET) delete process.env[k];
    Object.assign(process.env, SECRETS);
    process.env.SEO_ORCHESTRATOR = "legacy";
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
    (await import("@/lib/integration-health")).forgetIntegrationHealth();
  });
  afterEach(() => {
    process.env = { ...env };
    vi.unstubAllGlobals();
  });
  afterAll(() => setDbForTests(undefined));

  it("gives every available integration a state from what is set, and never returns a secret", async () => {
    const { integrationHealth } = await import("@/lib/integration-health");
    const rows = await integrationHealth();
    expect(rows.map((r) => r.id)).toEqual(catalogue.AVAILABLE_INTEGRATIONS.map((i) => i.id));
    const by = new Map(rows.map((r) => [r.id, r]));
    expect(by.get("cloudflare")).toMatchObject({ state: "configured", testable: true });
    expect(by.get("razorpay")).toMatchObject({ state: "degraded" }); // keys set, no webhook secret
    expect(by.get("turnstile")).toMatchObject({ state: "configured" });
    expect(by.get("mux")!.state).toBe("degraded"); // a secret without its token ID
    expect(by.get("mux")!.detail).toContain("MUX_TOKEN_ID");
    for (const id of ["litellm", "x-api", "dataforseo", "rag", "reddit", "practice-executor", "calcom", "media-storage", "content-sources"]) expect(by.get(id)!.state, id).toBe("not configured");
    const json = JSON.stringify(rows);
    for (const [k, v] of Object.entries(SECRETS)) if (/SECRET|TOKEN/.test(k)) expect(json, k).not.toContain(v);
  });

  it("tests Cloudflare with its existing zone check, keeps the result and shows it as the last check", async () => {
    const { integrationHealth, testDirectoryIntegration } = await import("@/lib/integration-health");
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(String(url));
      return String(url).includes("purge_cache") ? Response.json({ success: true, result: {} }) : Response.json({ success: false }, { status: 403 });
    }) as typeof fetch;
    const r = await testDirectoryIntegration("cloudflare", "admin", { fetchImpl });
    expect(r.ok).toBe(true);
    expect(calls.some((c) => c.includes(`/zones/${SECRETS.CLOUDFLARE_ZONE_ID}/purge_cache`))).toBe(true);
    expect(JSON.stringify(r)).not.toContain(SECRETS.CLOUDFLARE_API_TOKEN);
    const row = (await integrationHealth(["cloudflare"]))[0]!;
    expect(row.state).toBe("ok");
    expect(row.lastTest).toMatchObject({ ok: true });
  });

  it("draws the directory: every group, unavailable ones as Not available, Test only where a live check exists, no secret", async () => {
    const html = await page("integrations");
    expect(html).toMatch(/<option [^>]*selected=""[^>]*>Integrations<\/option>/); // the open group in the settings select (D-305)
    for (const g of areas.SETTINGS_SUBGROUPS.integrations) expect(html, g.id).toContain(g.label.replace("&", "&amp;"));
    for (const i of catalogue.INTEGRATIONS_CATALOGUE) expect(html, i.id).toContain(`id="integration-${i.id}"`);
    for (const i of catalogue.INTEGRATIONS_CATALOGUE) expect(html, i.id).toContain(i.name.replace("&", "&amp;"));
    expect(html.match(/>Not available</g)?.length).toBe(catalogue.INTEGRATIONS_CATALOGUE.filter((i) => i.unavailable).length); // each one's pill
    expect(html).toContain(">Not available (" + catalogue.INTEGRATIONS_CATALOGUE.filter((i) => i.unavailable).length + ")<"); // the state filter
    // One compact list: no card grid, no row of filter pills, no tabs; each configuration opens under its row.
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain("aria-pressed");
    expect(html).toContain("Test connection"); // Cloudflare is set
    for (const v of Object.values(SECRETS)) if (v.length > 20) expect(html).not.toContain(v);
    expect(html).not.toContain("Connections used here"); // the directory is not a category that uses them
  });

  it("lists what is set up first and hides the rest behind Show all, keeping every row's anchor (UI polish phase 5)", async () => {
    const html = await page("integrations");
    expect(html).toContain("Only those are listed below.");
    expect(html).toMatch(/Show all <!-- -->\d+|Show all \d+/);
    expect(html).toMatch(/<li hidden=""[^>]*><article id="integration-/); // hidden, not dropped: deep links still have a target
    expect(html).not.toMatch(/<li hidden=""[^>]*><article id="integration-cloudflare"/); // Cloudflare is set
  });

  it("starts an integration's own section with its state, and a category that uses integrations with Connections used here", async () => {
    const cf = await page("integrations", "cloudflare");
    expect(cf).toContain('id="integration-cloudflare"');
    expect(cf).toContain("Test connection");
    expect(cf).toContain('aria-label="Configure Cloudflare"'); // the form, under its row
    const payments = await page("payments");
    expect(payments).toContain("Connections used here");
    expect(payments).toContain(`href="${areas.settingsHref("razorpay")}"`);
    expect(payments).toContain(`href="${areas.settingsHref("calcom")}"`);
    expect(payments).not.toContain('type="password"'); // no credential form outside Integrations
    const editorial = await page("editorial", "topic-discovery");
    expect(editorial).toContain("Connections used here");
    expect(editorial).toContain(`href="${areas.settingsHref("x-api")}"`);
  });

  it("opens every section of Integrations under a row of the directory (D-169)", async () => {
    const { rowOfSection } = await import("@/app/admin/settings/sections/integration-directory");
    for (const s of areas.SETTINGS_SECTIONS.filter((x) => x.category === "integrations" && x.id !== "integration-directory")) {
      const row = rowOfSection(s.id);
      expect(row, s.id).toBeDefined();
      expect(catalogue.integrationDef(row!)?.unavailable, s.id).toBeUndefined();
    }
  });

  it("keeps calendar connections and their app passwords in Integrations → Connected calendars, never shown again", async () => {
    const { seal } = await import("@/lib/secrets");
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/db");
    const { providerOf } = await import("@/lib/calendars/store");
    const { integrationHealth } = await import("@/lib/integration-health");
    expect((await integrationHealth(["calendars"], { fresh: true }))[0]).toMatchObject({ id: "calendars", state: "not configured" });
    const password = "caldav-app-password-0123456789";
    const sealed = JSON.stringify(seal(JSON.stringify({ username: "me@example.com", password })));
    const db = await getDb();
    await db.execute(sql`insert into calendar_connection (provider, label, account, calendar_id, calendar_name, calendar_url, credentials, active)
      values ('caldav', 'Work calendar', 'me@example.com', 'https://dav.example.com/cal/', 'Launch plan', 'https://dav.example.com/cal/', ${sealed}::jsonb, true)`);
    try {
      // A connection saved before the move is the same row, read the same way: its app password still opens it.
      const { rowsOf } = await import("@/db/rows");
      const id = rowsOf<{ id: string }>(await db.execute(sql`select id from calendar_connection where label = 'Work calendar'`))[0]!.id;
      const { connection } = await providerOf(id);
      expect(connection.account).toBe("me@example.com");
      // Integrations draws the connection form (with its app password field) and the connection, never the password.
      const html = await page("integrations", "calendars");
      expect(html).toContain("Connect a calendar");
      expect(html).toContain('type="password"');
      expect(html).toContain("Work calendar");
      expect(html).not.toContain(password);
      const [health] = await integrationHealth(["calendars"], { fresh: true });
      expect(health).toMatchObject({ id: "calendars", state: "configured" });
      expect(health!.detail).toContain("Launch plan");
      expect(JSON.stringify(health)).not.toContain(password);
      // Editorial Settings names the calendar in use and links here; it has no calendar form of its own.
      const editorial = await page("editorial");
      expect(editorial).toContain("Launch plan");
      expect(editorial).toContain(`href="${areas.settingsHref("calendars")}"`);
      expect(editorial).not.toContain('type="password"');
    } finally {
      await db.execute(sql`delete from calendar_connection`);
    }
  }, 60_000);

  it("draws no password field in any section outside Integrations", async () => {
    for (const s of areas.SETTINGS_SECTIONS.filter((x) => x.category !== "integrations" && x.id !== "move-media")) {
      // Editorial Settings (D-310; four pages since D-319) shows the calendar in use, but the calendar connections (and their
      // app passwords) are in Integrations → Connected calendars.
      const html = await page(s.category, s.id);
      expect(html, s.id).not.toContain('type="password"');
    }
  }, 60_000);
});
