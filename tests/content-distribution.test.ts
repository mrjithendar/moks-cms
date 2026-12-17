import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { migrationsDir } from "@/db/migrate";
import { rowsOf } from "@/db/rows";
import type { ChannelAdapter, LookupOutcome, Recipient, SendInput, SendOutcome } from "@/lib/distribution/adapters";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * KAN-224 (D-429, migration 0138): distribution of approved content to LinkedIn, X, the newsletter, RSS and GitHub
 * cross-links, and its attribution. Every channel is a mock: nothing reaches a provider. Covers availability detection,
 * previews grounded in the approved revision (unpublished content excluded), per-channel approval bound to the exact
 * content, audience, account and schedule (stale on edit), consent and suppression, duplicate events, partial
 * failure, expired credentials, timeouts, reconciliation before retry, independent recovery, rate limits, rollback
 * (pause, cancel unsent, receipts kept, sent flagged) and attribution on controlled visits.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/settings", useSearchParams: () => new URLSearchParams() }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const store = await import("@/lib/distribution/store");
const { distributionConfig } = await import("@/lib/distribution/config");
const { campaignLink, canonicalOf, deliveryDigest, safeMedia } = await import("@/lib/distribution/channels");
const adapters = await import("@/lib/distribution/adapters");
const { attributionReport, checkControlledVisits, classifyVisit } = await import("@/lib/distribution/attribution");
const { loadDistribution } = await import("@/lib/distribution/view");
const { memberHash } = await import("@/lib/follow/mailchimp");
const deliveriesRoute = await import("@/app/api/admin/seo/distribution/deliveries/route");
const overviewRoute = await import("@/app/api/admin/seo/distribution/route");
const attributionRoute = await import("@/app/api/admin/seo/distribution/attribution/route");
const { DistributionView } = await import("@/app/admin/settings/sections/distribution");
const { renderToStaticMarkup } = await import("react-dom/server");

const ORIGIN = new URL("https://jithendar.com");
const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const AUTHOR: SessionUser = { ...ADMIN, id: "author", email: "author@example.com", role: "author" };
const WHO = { id: "admin", role: "admin", label: "admin@example.com" };
const AUTHOR_WHO = { id: "author", role: "author", label: "author@example.com" };
/** Every channel configured with fixture credentials (fakes, never sent anywhere). */
const ENV: Record<string, string> = {
  SITE_URL: "https://jithendar.com",
  DISTRIBUTION_LIVE_ADAPTERS: "true",
  DISTRIBUTION_TIMEOUT_MS: "1000",
  LINKEDIN_ACCESS_TOKEN: "fixture-linkedin-token",
  LINKEDIN_AUTHOR_URN: "urn:li:person:fixture1",
  LINKEDIN_API_VERSION: "fixture",
  X_USER_ACCESS_TOKEN: "fixture-x-token",
  X_ACCOUNT_HANDLE: "fixture_handle",
  MAILCHIMP_API_KEY: `${"a".repeat(32)}-us1`,
  MAILCHIMP_AUDIENCE_ID: "fixture123",
  NEWSLETTER_REPLY_TO: "editor@example.com",
  GITHUB_CROSSLINK_TOKEN: "fixture-github-token",
  GITHUB_CROSSLINK_REPO: "example/site",
};
const noJob = async () => true;
const DEPS = { env: ENV, origin: ORIGIN, enqueueJob: noJob };
const req = (url: string, method = "GET", body?: unknown) =>
  new Request(`https://jithendar.com${url}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

let db: Db;
const ids: Record<string, string> = {};
const DAY = 86_400_000;

async function seedPosts() {
  const base = { title: "Fixing CrashLoopBackOff", description: "What the restarts meant and how the probe was fixed.", category: "kubernetes", contentType: "article", authorId: "admin", collection: "blog" };
  const past = new Date(Date.now() - 3 * DAY);
  const rows = [
    { slug: "live", status: "published", publishedAt: past, featuredImage: { src: "/media/cover.png", alt: "Pod restart graph", width: 1200, height: 630 } },
    { slug: "no-alt", status: "published", publishedAt: past, featuredImage: { src: "/media/cover.png", alt: "", width: 1200, height: 630 } },
    { slug: "svg", status: "published", publishedAt: past, featuredImage: { src: "/media/diagram.svg", alt: "Diagram", width: 10, height: 10 } },
    { slug: "draft", status: "draft", publishedAt: null },
    { slug: "review", status: "review", publishedAt: null },
    { slug: "future", status: "published", publishedAt: new Date(Date.now() + 5 * DAY) },
    { slug: "trashed", status: "published", publishedAt: past, deletedAt: new Date() },
    { slug: "elsewhere", status: "published", publishedAt: past, canonicalUrl: "https://medium.com/@someone/original" },
    { slug: "moved", status: "published", publishedAt: past },
    { slug: "governed", status: "published", publishedAt: past },
  ];
  for (const r of rows) {
    const [p] = await db.insert(schema.post).values({ ...base, ...r }).returning({ id: schema.post.id });
    ids[r.slug] = p!.id;
  }
  await db.insert(schema.redirect).values({ fromPath: "/blog/moved", toPath: "/blog/live" });
  await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, post_id, approved_content_hash) values ('Governed', 'approved', 'measured', ${ids.governed}, editorial_content_hash(${ids.governed}::uuid))`);
}

type Answer = SendOutcome | "hang" | Error;
/** A mock channel: records every send, answers from a script, optional lookup and recipients. */
function mock(channel: SendInput["channel"], answers: Answer[] = [{ kind: "sent", providerRef: `${channel}-1`, providerUrl: `https://example.com/${channel}/1` }], extra: { lookup?: LookupOutcome[]; recipients?: Recipient[] } = {}) {
  const sent: SendInput[] = [];
  let i = 0;
  let l = 0;
  const adapter: ChannelAdapter = {
    channel,
    send: (input) => {
      sent.push(input);
      const a = answers[Math.min(i++, answers.length - 1)]!;
      if (a === "hang") return new Promise<SendOutcome>(() => {});
      if (a instanceof Error) return Promise.reject(a);
      return Promise.resolve(a);
    },
    ...(extra.lookup ? { lookup: async () => extra.lookup![Math.min(l++, extra.lookup!.length - 1)]! } : {}),
    ...(extra.recipients ? { recipients: async () => extra.recipients! } : {}),
  };
  return { adapter, sent };
}

const R = (address: string, status: Recipient["status"]): Recipient => ({ address, hash: memberHash(address), status });
const deliveries = async () => rowsOf<Record<string, unknown>>(await db.execute(sql`select * from content_distribution order by created_at, channel`));
const receiptRows = async () => rowsOf<Record<string, unknown>>(await db.execute(sql`select * from content_distribution_receipt order by created_at, id`));
const audits = async (prefix: string) => (await db.select().from(schema.auditLog)).filter((a) => a.action.startsWith(prefix));
const statusOf = async (id: string) => String(rowsOf<{ status: string }>(await db.execute(sql`select status from content_distribution where id = ${id}`))[0]!.status);
const edit = (slug: string, body = "Edited body") => db.execute(sql`update post set body = ${body}, version = version + 1 where id = ${ids[slug]}`);

async function approved(slug: string, channel: SendInput["channel"], input: Partial<Parameters<typeof store.createPreview>[2]> = {}) {
  const d = await store.createPreview(db, WHO, { postId: ids[slug]!, channel, ...input }, DEPS);
  return store.approveDelivery(db, WHO, d.id, d.digest, DEPS);
}

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
    { id: "author", name: "Author", email: "author@example.com", role: "author" },
  ]);
  await seedPosts();
  currentUser = ADMIN;
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("migration 0138 (KAN-224)", () => {
  const statements = (file: string) =>
    readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0138_content_distribution.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0138_content_distribution.down.sql");
  const run = async (file: string) => {
    for (const s of statements(file)) await db.execute(sql.raw(s));
  };
  const hasTable = async (n: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${n}`)).length > 0;

  it("refuses a sendable row without an approval bound to its digest, allows one live delivery per target, rolls back keeping receipts, and applies again", async () => {
    const ins = (status: string, approvedDigest: string | null, key = `k-${status}-${approvedDigest}`) =>
      db.execute(sql`insert into content_distribution (post_id, post_version, source_hash, channel, audience, account, schedule_at, body, link, digest, status, approved_by, approved_at, approved_digest, idempotency_key, created_by)
        values (${ids.live}, 1, 'h', 'x', 'public', '@a', now(), 'b', 'https://jithendar.com/blog/live', 'd1', ${status}, ${approvedDigest ? "admin" : null}, ${approvedDigest ? new Date().toISOString() : null}, ${approvedDigest}, ${approvedDigest ? key : null}, 'a')`);
    for (const s of ["approved", "sending", "retry", "sent", "ambiguous", "parked"]) await expect(ins(s, null)).rejects.toThrow();
    await expect(ins("approved", "other-digest")).rejects.toThrow(); // approval of another digest
    await ins("approved", "d1");
    await expect(ins("draft", null)).rejects.toThrow(); // one live delivery per post, channel, audience and account
    await expect(db.execute(sql`insert into content_distribution_suppression (channel, recipient_hash, reason, created_by) values ('newsletter', 'reader@example.com', 'manual', 'a')`)).rejects.toThrow(); // hashes only
    await db.execute(sql`insert into content_distribution_receipt (delivery_id, post_id, channel, event, actor) values (gen_random_uuid(), ${ids.live}, 'x', 'sent', 'system')`);
    await run(DOWN);
    expect(await hasTable("content_distribution")).toBe(false);
    expect(await hasTable("content_distribution_suppression")).toBe(false);
    expect(rowsOf(await db.execute(sql`select count(*)::int as n from content_distribution_receipt`))).toEqual([{ n: 1 }]); // receipts preserved
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0138_content_distribution.sql'`))).toHaveLength(0);
    await run(UP);
    expect(await hasTable("content_distribution")).toBe(true);
  });
});

describe("channel availability", () => {
  it("leaves every external channel disabled without configuration, explains why, and keeps RSS available", () => {
    const c = distributionConfig({ X_BEARER_TOKEN: "app-only" });
    expect(c.channels.rss.available).toBe(true);
    for (const ch of ["linkedin", "x", "newsletter", "github"] as const) {
      expect(c.channels[ch].available, ch).toBe(false);
      expect(c.channels[ch].why, ch).toMatch(/Requires manual configuration/);
    }
    expect(c.channels.x.why).toMatch(/X_BEARER_TOKEN is an app-only token/);
    expect(JSON.stringify(c)).not.toContain("app-only\""); // no credential value leaves config
  });

  it("keeps configured channels disabled until live adapters are allowed, then reports the accounts (names only)", () => {
    const off = distributionConfig({ ...ENV, DISTRIBUTION_LIVE_ADAPTERS: "" });
    expect(off.channels.linkedin.configured).toBe(true);
    expect(off.channels.linkedin.available).toBe(false);
    expect(off.channels.linkedin.why).toMatch(/DISTRIBUTION_LIVE_ADAPTERS/);
    const on = distributionConfig(ENV);
    expect(Object.values(on.channels).every((s) => s.available)).toBe(true);
    expect(on.channels.x.account).toBe("@fixture_handle");
    expect(on.channels.newsletter.account).toBe("mailchimp:fixture123");
    expect(JSON.stringify(on)).not.toMatch(/fixture-(linkedin|x|github)-token/);
    expect(distributionConfig({ ...ENV, LINKEDIN_AUTHOR_URN: "someone" }).channels.linkedin.available).toBe(false);
  });
});

describe("previews from the approved revision", () => {
  it("builds the canonical link with campaign parameters, channel limits and channel-safe media with alt text", async () => {
    const x = await store.createPreview(db, WHO, { postId: ids.live!, channel: "x" }, DEPS);
    const u = new URL(x.link);
    expect(`${u.origin}${u.pathname}`).toBe("https://jithendar.com/blog/live");
    expect(Object.fromEntries(u.searchParams)).toEqual({ utm_source: "x", utm_medium: "social", utm_campaign: "dist-live", utm_id: x.id.slice(0, 8) });
    expect(x.body.length).toBeLessThanOrEqual(280);
    expect(x.body).toContain(x.link);
    expect(x.media).toEqual({ url: "https://jithendar.com/media/cover.png", alt: "Pod restart graph", type: "png" });
    expect(x.checks.filter((c) => c.blocking)).toEqual([]);
    const li = await store.createPreview(db, WHO, { postId: ids.live!, channel: "linkedin", audience: "connections" }, DEPS);
    expect(li.body).not.toContain("https://"); // LinkedIn takes the link as the post's article card
    expect(li.account).toBe("urn:li:person:fixture1");
    const rss = await store.createPreview(db, WHO, { postId: ids.live!, channel: "rss" }, DEPS);
    expect(rss.media).toBeNull();
    expect(rss.account).toBe("https://jithendar.com/feed.xml");
    // SVG images are not channel-safe; an image without alt text blocks the approval until alt text is added.
    expect((await store.createPreview(db, WHO, { postId: ids.svg!, channel: "x" }, DEPS)).media).toBeNull();
    const noAlt = await store.createPreview(db, WHO, { postId: ids["no-alt"]!, channel: "x" }, DEPS);
    expect(noAlt.checks.some((c) => c.blocking && /alternative text/.test(c.text))).toBe(true);
    await expect(store.approveDelivery(db, WHO, noAlt.id, noAlt.digest, DEPS)).rejects.toThrow(/Fix these first/);
    const fixed = await store.editPreview(db, WHO, noAlt.id, { mediaAlt: "Restart counts by pod" }, DEPS);
    expect(fixed.media?.alt).toBe("Restart counts by pod");
    expect((await store.approveDelivery(db, WHO, fixed.id, fixed.digest, DEPS)).status).toBe("approved");
  });

  it("excludes unpublished, future, trashed, redirected, canonical-elsewhere and edited-after-approval articles", async () => {
    const reasons: Record<string, string> = { draft: "unpublished", review: "unpublished", future: "unpublished", trashed: "deleted", moved: "redirected", elsewhere: "canonical_elsewhere" };
    for (const [slug, reason] of Object.entries(reasons)) {
      await expect(store.createPreview(db, WHO, { postId: ids[slug]!, channel: "x" }, DEPS), slug).rejects.toMatchObject({ status: 409, issues: [reason] });
    }
    expect((await store.createPreview(db, WHO, { postId: ids.governed!, channel: "x" }, DEPS)).status).toBe("draft"); // the approved revision
    await edit("governed");
    await expect(store.createPreview(db, WHO, { postId: ids.governed!, channel: "linkedin" }, DEPS)).rejects.toMatchObject({ issues: ["edited_after_approval"] });
    expect(await deliveries()).toHaveLength(1);
  });

  it("only admins prepare previews, and an article is never prepared twice for the same channel, audience and account", async () => {
    await expect(store.createPreview(db, AUTHOR_WHO, { postId: ids.live!, channel: "x" }, DEPS)).rejects.toMatchObject({ status: 403 });
    await store.createPreview(db, WHO, { postId: ids.live!, channel: "x" }, DEPS);
    await expect(store.createPreview(db, WHO, { postId: ids.live!, channel: "x" }, DEPS)).rejects.toMatchObject({ status: 409 });
  });

  it("computes the same digest for the same content and a new one for any change of content, audience, account or schedule", () => {
    const d = { postId: "p", postVersion: 1, sourceHash: "h", channel: "x", audience: "public", account: "@a", scheduleAt: "2026-12-20T10:00:00Z", title: null, body: "b", link: "l", media: null };
    expect(deliveryDigest(d)).toBe(deliveryDigest({ ...d }));
    for (const change of [{ body: "c" }, { audience: "connections" }, { account: "@b" }, { scheduleAt: "2026-12-20T11:00:00Z" }, { sourceHash: "h2" }, { media: { url: "u", alt: "x", type: "png" } }]) expect(deliveryDigest({ ...d, ...change })).not.toBe(deliveryDigest(d));
    expect(canonicalOf({ collection: "blog", slug: "a", canonicalUrl: "http://jithendar.com/blog/a" }, ORIGIN)).toBeNull();
    expect(campaignLink("https://jithendar.com/blog/a", "newsletter", "a", "12345678-aaaa").campaign.utm_medium).toBe("email");
    expect(safeMedia("x", { src: "https://cdn.example.org/x.png", alt: "x" }, ORIGIN).media).toBeNull();
    expect(safeMedia("x", { src: "https://cdn.example.org/x.png", alt: "x" }, ORIGIN, ["cdn.example.org"]).media?.url).toBe("https://cdn.example.org/x.png");
  });
});

describe("per-channel approval bound to exact content, audience, account and schedule", () => {
  it("records an admin's approval of the digest they saw, audited, and refuses authors, stale digests and disabled channels", async () => {
    const d = await store.createPreview(db, WHO, { postId: ids.live!, channel: "github", audience: "issue:12" }, DEPS);
    await expect(store.approveDelivery(db, AUTHOR_WHO, d.id, d.digest, DEPS)).rejects.toMatchObject({ status: 403 });
    await expect(store.approveDelivery(db, { id: "system", role: "admin", label: "system" }, d.id, d.digest, DEPS)).rejects.toMatchObject({ status: 403 });
    await expect(store.approveDelivery(db, WHO, d.id, "0".repeat(64), DEPS)).rejects.toThrow(/changed since you looked/);
    await expect(store.approveDelivery(db, WHO, d.id, d.digest, { ...DEPS, env: { ...ENV, GITHUB_CROSSLINK_TOKEN: "" } })).rejects.toThrow(/disabled/);
    await expect(store.approveDelivery(db, WHO, d.id, d.digest, { ...DEPS, env: { ...ENV, GITHUB_CROSSLINK_REPO: "other/repo" } })).rejects.toThrow(/configured account/);
    const queued: unknown[] = [];
    const a = await store.approveDelivery(db, WHO, d.id, d.digest, { ...DEPS, enqueueJob: async (...args: unknown[]) => (queued.push(args), true) });
    expect(a.status).toBe("approved");
    expect(a.approvedBy).toBe("admin@example.com");
    expect(queued).toHaveLength(1);
    const [log] = await audits("distribution.approved");
    expect(log?.severity).toBe("notice");
    expect(log?.detail).toMatchObject({ channel: "github", audience: "issue:12", account: "example/site", digest: d.digest });
  });

  it("withdraws an approval when the post is edited, and invalidates stale approvals when the source article is edited", async () => {
    const a = await approved("live", "x");
    const e = await store.editPreview(db, WHO, a.id, { body: `New words ${a.link}` }, DEPS);
    expect(e.status).toBe("draft");
    expect(e.digest).not.toBe(a.digest);
    expect(e.statusReason).toMatch(/approve again/);
    const again = await store.approveDelivery(db, WHO, e.id, e.digest, DEPS);
    const li = await approved("live", "linkedin");
    await edit("live");
    const x = mock("x");
    const l = mock("linkedin");
    const res = await store.processDistribution(db, { ...DEPS, adapters: { x: x.adapter, linkedin: l.adapter } });
    expect(res.stale).toBe(2);
    expect(x.sent).toHaveLength(0);
    expect(l.sent).toHaveLength(0);
    expect(await statusOf(again.id)).toBe("stale");
    expect(await statusOf(li.id)).toBe("stale");
    await expect(store.approveDelivery(db, WHO, li.id, li.digest, DEPS)).rejects.toThrow(/stale/);
    // A new preview of the edited (published, ungoverned) article can be prepared and approved.
    expect((await approved("live", "x")).status).toBe("approved");
  });

  it("excludes an article that is unpublished after approval", async () => {
    const a = await approved("live", "x");
    await db.execute(sql`update post set status = 'draft', version = version + 1 where id = ${ids.live}`);
    const x = mock("x");
    await store.processDistribution(db, { ...DEPS, adapters: { x: x.adapter } });
    expect(x.sent).toHaveLength(0);
    expect(await statusOf(a.id)).toBe("stale");
  });
});

describe("dispatch with mocks for every channel", () => {
  const recipients = [R("one@example.com", "subscribed"), R("two@example.com", "subscribed"), R("gone@example.com", "unsubscribed"), R("new@example.com", "pending"), R("bounced@example.com", "cleaned"), R("blocked@example.com", "subscribed")];

  it("sends each approved delivery once on duplicate events, applies consent and suppression, and keeps no address", async () => {
    await store.suppressRecipients(db, WHO, [{ recipient: "Blocked@Example.com", reason: "unsubscribed" }]);
    for (const c of ["linkedin", "x", "newsletter", "rss", "github"] as const) await approved("live", c, c === "github" ? { audience: "issue:3" } : {});
    const m = { linkedin: mock("linkedin"), x: mock("x"), newsletter: mock("newsletter", undefined, { recipients }), rss: adapters.rssAdapter("https://jithendar.com/feed.xml"), github: mock("github") };
    const deps = { ...DEPS, adapters: { linkedin: m.linkedin.adapter, x: m.x.adapter, newsletter: m.newsletter.adapter, rss: m.rss, github: m.github.adapter } };
    // Duplicate events: two workers at once, then the same event again.
    await Promise.all([store.processDistribution(db, deps), store.processDistribution(db, deps)]);
    await store.processDistribution(db, deps);
    for (const c of ["linkedin", "x", "newsletter", "github"] as const) expect(m[c].sent, c).toHaveLength(1);
    expect((await deliveries()).map((d) => d.status)).toEqual(["sent", "sent", "sent", "sent", "sent"]);
    expect(m.newsletter.sent[0]!.recipients).toEqual(["one@example.com", "two@example.com"]);
    const keys = Object.values(m).flatMap((x) => ("sent" in x ? x.sent.map((s) => s.idempotencyKey) : []));
    expect(new Set(keys).size).toBe(keys.length);
    const sentReceipts = (await receiptRows()).filter((r) => r.event === "sent");
    expect(sentReceipts).toHaveLength(5);
    const nl = sentReceipts.find((r) => r.channel === "newsletter")!;
    expect((nl.detail as { recipients: unknown }).recipients).toEqual({ audience: 6, eligible: 2, noConsent: 3, suppressed: 1 });
    const stored = JSON.stringify(await receiptRows());
    for (const r of recipients) expect(stored).not.toContain(r.address); // counts only, never a recipient address
    const suppressed = JSON.stringify(rowsOf(await db.execute(sql`select recipient_hash, reason from content_distribution_suppression`)));
    for (const r of recipients) expect(suppressed).not.toContain(r.address); // only MD5 member hashes are kept
    // A sent delivery is never reposted: no second preview for the same target, and no second approval.
    await expect(store.createPreview(db, WHO, { postId: ids.live!, channel: "x" }, DEPS)).rejects.toMatchObject({ status: 409 });
  });

  it("does not email an article the new-post announcement already sent to subscribers", async () => {
    const d = await store.createPreview(db, WHO, { postId: ids.live!, channel: "newsletter" }, DEPS);
    await db.insert(schema.postAnnouncement).values({ postId: ids.live!, status: "done", emailStatus: "sent" });
    await expect(store.approveDelivery(db, WHO, d.id, d.digest, DEPS)).rejects.toThrow(/already emailed/);
  });

  it("handles partial failure, expired credentials and timeouts per channel, reconciles before any retry, and recovers each channel on its own", async () => {
    const x = await approved("live", "x");
    const li = await approved("live", "linkedin");
    const gh = await approved("live", "github", { audience: "issue:3" });
    const nl = await approved("live", "newsletter");
    const rss = await approved("live", "rss");
    const m = {
      x: mock("x", ["hang", { kind: "sent", providerRef: "x-9", providerUrl: "https://x.com/fixture_handle/status/9" }]),
      linkedin: mock("linkedin", [{ kind: "credentials", httpStatus: 401, detail: "Token expired." }, { kind: "sent", providerRef: "li-1", providerUrl: null }]),
      github: mock("github", [{ kind: "throttled", httpStatus: 429, retryAfterMs: 1000, detail: "Slow down." }, { kind: "sent", providerRef: "gh-1", providerUrl: "https://github.com/example/site/issues/3#c1" }]),
      newsletter: mock("newsletter", [{ kind: "ambiguous", httpStatus: 502, detail: "Bad gateway." }], { recipients, lookup: [{ kind: "found", providerRef: "camp-1", providerUrl: null }] }),
    };
    const deps = { ...DEPS, adapters: { x: m.x.adapter, linkedin: m.linkedin.adapter, github: m.github.adapter, newsletter: m.newsletter.adapter, rss: adapters.rssAdapter("https://jithendar.com/feed.xml") } };
    const first = await store.processDistribution(db, deps);
    const by = Object.fromEntries(first.channels.map((c) => [c.channel, c]));
    expect(by.x!.ambiguous).toBe(1); // timed out: may have gone out
    expect(by.linkedin!.parked).toBe(1); // expired credentials park LinkedIn only
    expect(by.github!.retry).toBe(1);
    expect(by.newsletter!.ambiguous).toBe(1);
    expect(by.rss!.sent).toBe(1); // unaffected by the others
    expect([await statusOf(x.id), await statusOf(li.id), await statusOf(gh.id), await statusOf(nl.id), await statusOf(rss.id)]).toEqual(["ambiguous", "parked", "retry", "ambiguous", "sent"]);

    // Ambiguous sends are never retried before reconciliation, even when due again.
    const later = { ...deps, now: new Date(Date.now() + 2 * 3_600_000) };
    await store.processDistribution(db, later);
    expect(m.x.sent).toHaveLength(1);
    expect(m.github.sent).toHaveLength(2); // the throttled one was retried after its backoff
    expect(await statusOf(gh.id)).toBe("sent");
    // The newsletter's provider lookup found the campaign: reconciled as sent, not sent again.
    expect(await statusOf(nl.id)).toBe("sent");
    expect(m.newsletter.sent).toHaveLength(1);
    // X offers no lookup: a person reconciles it. "Not sent" allows exactly one more send.
    await expect(store.reconcileDelivery(db, WHO, x.id, { useLookup: true }, { adapters: { x: m.x.adapter }, enqueueJob: noJob })).rejects.toThrow(/no lookup/);
    await expect(store.reconcileDelivery(db, AUTHOR_WHO, x.id, { outcome: "not_sent" }, { enqueueJob: noJob })).rejects.toMatchObject({ status: 403 });
    expect((await store.reconcileDelivery(db, WHO, x.id, { outcome: "not_sent" }, { enqueueJob: noJob })).status).toBe("retry");
    // LinkedIn stays parked until its credential is renewed and an admin resumes it.
    await expect(store.resumeChannel(db, WHO, "linkedin", { env: { ...ENV, LINKEDIN_ACCESS_TOKEN: "" }, enqueueJob: noJob })).rejects.toThrow(/still disabled/);
    expect(await store.resumeChannel(db, WHO, "linkedin", { env: ENV, enqueueJob: noJob })).toEqual({ resumed: 1 });
    await store.processDistribution(db, later);
    expect(await statusOf(x.id)).toBe("sent");
    expect(await statusOf(li.id)).toBe("sent");
    expect(m.x.sent).toHaveLength(2);
    expect(m.linkedin.sent).toHaveLength(2);
    expect(m.x.sent[0]!.idempotencyKey).toBe(m.x.sent[1]!.idempotencyKey);
    // Nothing more goes out on further events.
    await store.processDistribution(db, later);
    expect([m.x.sent.length, m.linkedin.sent.length, m.github.sent.length, m.newsletter.sent.length]).toEqual([2, 2, 2, 1]);
    const events = (await receiptRows()).map((r) => `${r.channel}:${r.event}`);
    for (const e of ["x:ambiguous", "x:reconciled_not_sent", "x:sent", "linkedin:parked", "linkedin:resumed", "linkedin:sent", "github:throttled", "github:sent", "newsletter:ambiguous", "newsletter:reconciled_sent", "rss:sent"]) expect(events, e).toContain(e);
    expect(await audits("distribution.reconciled")).toHaveLength(2);
  });

  it("treats a thrown adapter as ambiguous, fails a final refusal, and respects the hourly rate limit and the pause switch", async () => {
    const a = await approved("live", "x");
    const thrown = mock("x", [new Error("socket hang up")]);
    await store.processDistribution(db, { ...DEPS, adapters: { x: thrown.adapter } });
    expect(await statusOf(a.id)).toBe("ambiguous");
    const b = await approved("live", "linkedin");
    await store.processDistribution(db, { ...DEPS, adapters: { linkedin: mock("linkedin", [{ kind: "rejected", httpStatus: 422, detail: "Invalid author." }]).adapter } });
    expect(await statusOf(b.id)).toBe("failed");
    // Rate limit: one RSS record an hour.
    const env = { ...ENV, DISTRIBUTION_RATE_RSS: "1" };
    await db.execute(sql`insert into content_distribution_receipt (delivery_id, post_id, channel, event, actor) values (gen_random_uuid(), ${ids.live}, 'rss', 'sent', 'system')`);
    const r = await approved("live", "rss");
    const res = await store.processDistribution(db, { ...DEPS, env, adapters: { rss: adapters.rssAdapter("https://jithendar.com/feed.xml") } });
    expect(res.channels.find((c) => c.channel === "rss")!.deferred).toBe(1);
    expect(await statusOf(r.id)).toBe("approved");
    // Paused: nothing is sent, nothing is lost.
    await store.saveDistributionSettings(db, WHO, { paused: true });
    expect((await store.processDistribution(db, { ...DEPS, adapters: { rss: adapters.rssAdapter("x") } })).paused).toBe(true);
    expect((await store.processDistribution(db, { ...DEPS, env: { ...ENV, DISTRIBUTION_PAUSED: "true" } })).paused).toBe(true);
    expect(await statusOf(r.id)).toBe("approved");
    // Resume queues one look at what is due (a job that ran while paused sent nothing); pausing queues nothing.
    const queued: unknown[] = [];
    const q = async (...args: unknown[]) => (queued.push(args), true);
    await store.saveDistributionSettings(db, WHO, { paused: true }, { enqueueJob: q });
    expect(queued).toHaveLength(0);
    await store.saveDistributionSettings(db, WHO, { paused: false }, { enqueueJob: q });
    expect(queued).toHaveLength(1);
  });

  it("waits for the schedule the approval named", async () => {
    const a = await approved("live", "x", { scheduleAt: new Date(Date.now() + DAY).toISOString() });
    const x = mock("x");
    await store.processDistribution(db, { ...DEPS, adapters: { x: x.adapter } });
    expect(x.sent).toHaveLength(0);
    await store.processDistribution(db, { ...DEPS, now: new Date(Date.now() + DAY + 60_000), adapters: { x: x.adapter } });
    expect(x.sent).toHaveLength(1);
    expect(await statusOf(a.id)).toBe("sent");
  });
});

describe("rollback", () => {
  it("pauses dispatch, cancels unsent work, preserves receipts and flags sent content for a person, without deleting or reposting", async () => {
    const sent = await approved("live", "x");
    const x = mock("x");
    await store.processDistribution(db, { ...DEPS, adapters: { x: x.adapter } });
    const waiting = await approved("live", "linkedin");
    const draft = await store.createPreview(db, WHO, { postId: ids.live!, channel: "rss" }, DEPS);
    const before = (await receiptRows()).length;
    await expect(store.rollbackDistribution(db, AUTHOR_WHO, "stop")).rejects.toMatchObject({ status: 403 });
    const r = await store.rollbackDistribution(db, WHO, "campaign withdrawn");
    expect(r).toEqual({ paused: true, cancelled: 2, flagged: 1 });
    expect(await store.getDistributionSettings(db)).toEqual({ paused: true });
    expect([await statusOf(sent.id), await statusOf(waiting.id), await statusOf(draft.id)]).toEqual(["sent", "cancelled", "cancelled"]);
    const [row] = rowsOf<{ follow_up_required: boolean; follow_up_note: string }>(await db.execute(sql`select follow_up_required, follow_up_note from content_distribution where id = ${sent.id}`));
    expect(row!.follow_up_required).toBe(true);
    expect(row!.follow_up_note).toMatch(/campaign withdrawn/);
    expect((await receiptRows()).length).toBeGreaterThan(before); // only added to
    expect(x.sent).toHaveLength(1); // nothing reposted
    await store.saveDistributionSettings(db, WHO, { paused: false }, { enqueueJob: noJob });
    await store.processDistribution(db, { ...DEPS, adapters: { x: x.adapter, linkedin: mock("linkedin").adapter } });
    expect(x.sent).toHaveLength(1);
    expect((await audits("distribution.rollback"))[0]?.severity).toBe("warning");
    await store.closeFollowUp(db, WHO, sent.id, "Checked the post; left it up.");
    await expect(store.closeFollowUp(db, WHO, sent.id, "again")).rejects.toThrow();
  });
});

describe("attribution", () => {
  async function sentAt(channel: "linkedin" | "x" | "newsletter", when: Date) {
    const d = await approved("live", channel);
    await db.execute(sql`update content_distribution set status = 'sent', sent_at = ${when.toISOString()} where id = ${d.id}`);
    return d;
  }

  it("attributes controlled visits by campaign, referrer or nothing, and says when GA4 cannot see them", async () => {
    const li = await sentAt("linkedin", new Date());
    const refs = [{ id: li.id, channel: "linkedin" as const, postId: ids.live!, campaign: li.campaign }];
    const viaLink = classifyVisit({ url: li.link, referrer: "https://www.linkedin.com/", consent: true }, refs, ORIGIN);
    expect(viaLink).toMatchObject({ basis: "campaign", channel: "linkedin", deliveryId: li.id, ga4Visible: true, expectedGa4Group: "Organic Social" });
    expect(classifyVisit({ url: "https://jithendar.com/blog/live", referrer: "https://t.co/abc", consent: true }, refs, ORIGIN)).toMatchObject({ basis: "referrer", channel: "x", deliveryId: null });
    expect(classifyVisit({ url: li.link, referrer: null, consent: false }, refs, ORIGIN)).toMatchObject({ channel: "linkedin", ga4Visible: false, expectedGa4Group: null });
    expect(classifyVisit({ url: "https://jithendar.com/blog/live", referrer: null, consent: true }, refs, ORIGIN)).toMatchObject({ basis: "none", channel: null, expectedGa4Group: "Direct" });
    expect(classifyVisit({ url: "https://evil.example/blog/live?utm_source=x", consent: true }, refs, ORIGIN).note).toMatch(/Not an address on this site/);
    const check = await checkControlledVisits(
      db,
      [
        { label: "LinkedIn link", url: li.link, referrer: "https://www.linkedin.com/", consent: true, expectChannel: "linkedin", expectDeliveryId: li.id },
        { label: "Copied link", url: "https://jithendar.com/blog/live", consent: true, expectChannel: null },
        { label: "Wrong expectation", url: "https://jithendar.com/blog/live", referrer: "https://github.com/x", consent: true, expectChannel: "x" },
      ],
      ORIGIN,
    );
    expect([check.matched, check.mismatched]).toEqual([2, 1]);
  });

  it("reports receipts, GA4 referrals by channel group and key events after the first send, with shared groups and limits", async () => {
    const start = new Date(Date.UTC(2026, 11, 1));
    await sentAt("linkedin", start);
    await sentAt("x", new Date(start.getTime() + 3_600_000));
    await sentAt("newsletter", new Date(start.getTime() + DAY));
    const landing = "https://jithendar.com/blog/live";
    const ga4 = (date: string, group: string, sessions: number, keyEvents: number, page = landing) =>
      db.execute(sql`insert into seo_ga4_page_daily (date, landing_page, channel_group, device, country, new_vs_returning, sessions, engaged_sessions, key_events) values (${date}, ${page}, ${group}, 'desktop', 'IN', 'new', ${sessions}, ${sessions}, ${keyEvents})`);
    // Controlled visits as GA4 recorded them: 3 social sessions (1 key event), 2 email sessions, 1 direct; one before.
    await ga4("2026-12-01", "Organic Social", 2, 1);
    await ga4("2026-12-02", "Organic Social", 1, 0);
    await ga4("2026-12-02", "Email", 2, 0);
    await ga4("2026-12-03", "Direct", 1, 0);
    await ga4("2026-11-20", "Organic Search", 4, 0);
    await ga4("2026-12-02", "Organic Social", 9, 9, "https://jithendar.com/blog/other");
    const r = await attributionReport(db, ids.live!, { origin: ORIGIN });
    expect(r.window).toEqual({ start: "2026-12-01", end: "2026-12-28" });
    expect(r.receipts.map((x) => [x.channel, x.sent])).toEqual([["linkedin", 1], ["x", 1], ["newsletter", 1]]);
    const social = r.referrals.find((x) => x.group === "Organic Social")!;
    expect(social).toMatchObject({ sessions: 3, keyEvents: 1, channels: ["linkedin", "x"], shared: true });
    expect(r.referrals.find((x) => x.group === "Email")).toMatchObject({ sessions: 2, channels: ["newsletter"], shared: false });
    expect(r.referrals.find((x) => x.group === "Direct")).toMatchObject({ sessions: 1, channels: [] });
    expect(r.conversions).toBe(1);
    expect(r.before).toEqual({ sessions: 4, keyEvents: 0 });
    expect(r.limits.join(" ")).toMatch(/Dark social is not measurable/);
    expect(r.limits.join(" ")).toMatch(/never receives the campaign parameters/);
  });
});

describe("real adapters against a fake fetch", () => {
  const input = (channel: SendInput["channel"], extra: Partial<SendInput> = {}): SendInput => ({ deliveryId: "d", idempotencyKey: "key123", channel, audience: "public", account: "@fixture_handle", title: "T", body: "Body https://jithendar.com/blog/live", link: "https://jithendar.com/blog/live", media: null, siteName: "Site", ...extra });
  const fake = (answers: { status: number; body?: unknown; headers?: Record<string, string> }[]) => {
    const calls: { url: string; init?: RequestInit }[] = [];
    let i = 0;
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      const a = answers[Math.min(i++, answers.length - 1)]!;
      return new Response(a.body === undefined ? null : JSON.stringify(a.body), { status: a.status, headers: a.headers });
    }) as unknown as typeof fetch;
    return { f, calls };
  };
  const signal = new AbortController().signal;

  it("X: maps 201, 401, 429 and 5xx, and sends the user token only to the API", async () => {
    const ok = fake([{ status: 201, body: { data: { id: "99" } } }]);
    expect(await adapters.xAdapter(ENV, ok.f).send(input("x"), signal)).toMatchObject({ kind: "sent", providerRef: "99", providerUrl: "https://x.com/fixture_handle/status/99" });
    expect(ok.calls[0]!.url).toBe("https://api.x.com/2/tweets");
    expect(JSON.parse(String(ok.calls[0]!.init!.body))).toEqual({ text: "Body https://jithendar.com/blog/live" });
    expect((await adapters.xAdapter(ENV, fake([{ status: 401, body: { title: "Unauthorized" } }]).f).send(input("x"), signal)).kind).toBe("credentials");
    expect(await adapters.xAdapter(ENV, fake([{ status: 429, headers: { "retry-after": "30" } }]).f).send(input("x"), signal)).toMatchObject({ kind: "throttled", retryAfterMs: 30_000 });
    expect((await adapters.xAdapter(ENV, fake([{ status: 503 }]).f).send(input("x"), signal)).kind).toBe("ambiguous");
    expect((await adapters.xAdapter(ENV, fake([{ status: 403, body: { detail: "Forbidden" } }]).f).send(input("x"), signal)).kind).toBe("rejected");
    const boom = (async () => {
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    }) as unknown as typeof fetch;
    expect(await adapters.xAdapter(ENV, boom).send(input("x"), signal)).toMatchObject({ kind: "ambiguous", detail: /Timed out/ });
  });

  it("LinkedIn: posts as the configured author with the article card and the audience's visibility", async () => {
    const ok = fake([{ status: 201, headers: { "x-restli-id": "urn:li:share:1" } }]);
    const out = await adapters.linkedinAdapter(ENV, ok.f).send(input("linkedin", { account: "urn:li:person:fixture1", audience: "connections" }), signal);
    expect(out).toMatchObject({ kind: "sent", providerRef: "urn:li:share:1" });
    const body = JSON.parse(String(ok.calls[0]!.init!.body));
    expect(body).toMatchObject({ author: "urn:li:person:fixture1", visibility: "CONNECTIONS", content: { article: { source: "https://jithendar.com/blog/live" } } });
  });

  it("GitHub: comments with the key as a marker, and a lookup finds it", async () => {
    const ok = fake([{ status: 201, body: { id: 7, html_url: "https://github.com/example/site/issues/3#issuecomment-7" } }]);
    await adapters.githubAdapter(ENV, ok.f).send(input("github", { audience: "issue:3" }), signal);
    expect(ok.calls[0]!.url).toBe("https://api.github.com/repos/example/site/issues/3/comments");
    expect(JSON.parse(String(ok.calls[0]!.init!.body)).body).toContain("<!-- moks-distribution:key123 -->");
    const found = fake([{ status: 200, body: [{ id: 1, body: "other" }, { id: 7, html_url: "u", body: "x <!-- moks-distribution:key123 -->" }] }]);
    expect(await adapters.githubAdapter(ENV, found.f).lookup!({ idempotencyKey: "key123", audience: "issue:3", account: "example/site" })).toEqual({ kind: "found", providerRef: "7", providerUrl: "u" });
    const none = fake([{ status: 200, body: [] }]);
    expect(await adapters.githubAdapter(ENV, none.f).lookup!({ idempotencyKey: "key123", audience: "issue:3", account: "example/site" })).toEqual({ kind: "not_found" });
  });

  it("Mailchimp: a static segment of the eligible addresses, a campaign to it titled with the key, content, send; lookup by the key", async () => {
    const ok = fake([{ status: 200, body: { id: 55 } }, { status: 200, body: { id: "c1", web_id: 9 } }, { status: 200, body: {} }, { status: 204 }]);
    const out = await adapters.newsletterAdapter(ENV, ok.f).send(input("newsletter", { recipients: ["one@example.com"] }), signal);
    expect(out).toMatchObject({ kind: "sent", providerRef: "c1", detail: { recipients: 1 } });
    expect(ok.calls.map((c) => `${c.init?.method} ${new URL(c.url).pathname}`)).toEqual(["POST /3.0/lists/fixture123/segments", "POST /3.0/campaigns", "PUT /3.0/campaigns/c1/content", "POST /3.0/campaigns/c1/actions/send"]);
    expect(JSON.parse(String(ok.calls[0]!.init!.body)).static_segment).toEqual(["one@example.com"]);
    expect(JSON.parse(String(ok.calls[1]!.init!.body))).toMatchObject({ recipients: { list_id: "fixture123", segment_opts: { saved_segment_id: 55 } }, settings: { title: expect.stringContaining("[dist:key123]") } });
    const look = fake([{ status: 200, body: { campaigns: [{ id: "c1", status: "sent", settings: { title: "T [dist:key123]" } }] } }]);
    expect(await adapters.newsletterAdapter(ENV, look.f).lookup!({ idempotencyKey: "key123", audience: "subscribers", account: "x" })).toMatchObject({ kind: "found", providerRef: "c1" });
    expect((await adapters.newsletterAdapter(ENV, fake([{ status: 500, body: { title: "Oops" } }]).f).send(input("newsletter", { recipients: ["a@example.com"] }), signal)).kind).toBe("ambiguous");
    const members = fake([{ status: 200, body: { members: [{ email_address: "A@example.com", status: "subscribed" }, { email_address: "b@example.com", status: "unsubscribed" }], total_items: 2 } }]);
    expect(await adapters.newsletterAdapter(ENV, members.f).recipients!()).toEqual([
      { address: "A@example.com", hash: memberHash("a@example.com"), status: "subscribed" },
      { address: "b@example.com", hash: memberHash("b@example.com"), status: "unsubscribed" },
    ]);
  });
});

describe("admin API and settings section", () => {
  it("is admin-only, prepares, approves and reports through the API, and checks controlled visits", async () => {
    vi.stubEnv("SITE_URL", "https://jithendar.com");
    currentUser = AUTHOR;
    expect((await deliveriesRoute.POST(req("/api/admin/seo/distribution/deliveries", "POST", { postId: ids.live, channel: "rss" }))).status).toBe(403);
    currentUser = ADMIN;
    const created = await deliveriesRoute.POST(req("/api/admin/seo/distribution/deliveries", "POST", { postId: ids.live, channel: "rss" }));
    expect(created.status).toBe(201);
    const { delivery } = (await created.json()) as { delivery: { id: string; digest: string } };
    const refused = await deliveriesRoute.POST(req("/api/admin/seo/distribution/deliveries", "POST", { postId: ids.draft, channel: "rss" }));
    expect(refused.status).toBe(409);
    const ok = await deliveriesRoute.PATCH(req("/api/admin/seo/distribution/deliveries", "PATCH", { action: "approve", id: delivery.id, digest: delivery.digest }));
    expect(ok.status).toBe(200);
    const overview = (await (await overviewRoute.GET(req("/api/admin/seo/distribution"))).json()) as { deliveries: { status: string }[]; channels: { channel: string; available: boolean }[] };
    expect(overview.deliveries.map((d) => d.status)).toEqual(["approved"]);
    expect(overview.channels.find((c) => c.channel === "linkedin")?.available).toBe(false);
    const visits = await attributionRoute.POST(req("/api/admin/seo/distribution/attribution", "POST", { visits: [{ url: "https://jithendar.com/blog/live", consent: true, expectChannel: null }] }));
    expect(((await visits.json()) as { matched: number }).matched).toBe(1);
    expect((await attributionRoute.GET(req(`/api/admin/seo/distribution/attribution?postId=${ids.live}`))).status).toBe(200);
    expect((await overviewRoute.PUT(req("/api/admin/seo/distribution", "PUT", { paused: true }))).status).toBe(200);
    const cross = new Request("https://jithendar.com/api/admin/seo/distribution", { method: "PUT", headers: { origin: "https://evil.example", host: "jithendar.com", "content-type": "application/json" }, body: JSON.stringify({ paused: false }) });
    expect((await overviewRoute.PUT(cross)).status).toBe(403);
  });

  it("renders the section with disabled channels explained, the approval controls and the limits, and no credential", async () => {
    const d = await store.createPreview(db, WHO, { postId: ids.live!, channel: "x" }, DEPS);
    const data = await loadDistribution({ ...ENV, X_USER_ACCESS_TOKEN: "", DISTRIBUTION_LIVE_ADAPTERS: "true" }, db);
    const html = renderToStaticMarkup(createElement(DistributionView, { data }));
    expect(html).toContain("Requires manual configuration: X_USER_ACCESS_TOKEN");
    expect(html).toContain("Approve this exact post");
    expect(html).toContain("Pause dispatch");
    expect(html).toContain("Dark social is not measurable");
    expect(html).toContain(d.link.replace(/&/g, "&amp;"));
    expect(html).not.toMatch(/fixture-(linkedin|x|github)-token/);
    expect(html).not.toContain("a".repeat(32));
  });
});
