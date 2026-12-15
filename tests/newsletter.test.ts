import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { mailchimpConfig, newsletterSettings, webPushSettings } from "@/lib/follow/config";
import { campaignHtml, campaignUrl, createCampaign, MailchimpError, memberHash, sendCampaign, subscribe } from "@/lib/follow/mailchimp";
import { announceable, announcePostHandler, goesLive, queueAnnouncement } from "@/lib/follow/announce";
import { createPost, publishPost, updatePost, type Actor } from "@/lib/posts";
import { b64u } from "@/lib/web-push/crypto";
import { createECDH } from "node:crypto";
import { freshDb } from "./db-helpers";

/** The Mailchimp newsletter and new-post announcements (D-187): lib/follow. */

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

// Built at run time so it does not look like a real key to secret scanners.
const KEY = `${"0f".repeat(16)}-us21`;
const cfg = mailchimpConfig({ MAILCHIMP_API_KEY: KEY, MAILCHIMP_AUDIENCE_ID: "a1b2c3d4e5" })!;

type Call = { method: string; url: string; body: unknown; auth: string };
function fakeMailchimp(handler: (c: Call) => { status: number; json?: unknown }) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const c: Call = { method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : undefined, auth: (init.headers as Record<string, string>).Authorization ?? "" };
    calls.push(c);
    const r = handler(c);
    return new Response(r.json === undefined ? null : JSON.stringify(r.json), { status: r.status });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe("settings", () => {
  it("reads the Mailchimp key's data centre and refuses malformed values", () => {
    expect(cfg).toEqual({ apiKey: KEY, dataCenter: "us21", audienceId: "a1b2c3d4e5" });
    expect(mailchimpConfig({ MAILCHIMP_API_KEY: "nope", MAILCHIMP_AUDIENCE_ID: "a1b2c3d4e5" })).toBeNull();
    expect(mailchimpConfig({ MAILCHIMP_API_KEY: KEY })).toBeNull();
  });

  it("keeps campaigns as drafts unless sending is chosen, with the signup and browser notifications on by default", () => {
    expect(newsletterSettings({}, "Site")).toMatchObject({ signup: true, campaigns: "draft", fromName: "Site" });
    expect(newsletterSettings({ NEWSLETTER_CAMPAIGNS: "send", NEWSLETTER_SIGNUP_DISABLED: "true" }, "Site")).toMatchObject({ signup: false, campaigns: "send" });
    expect(newsletterSettings({ NEWSLETTER_CAMPAIGNS: "weird" }, "Site").campaigns).toBe("draft");
    expect(webPushSettings({}).enabled).toBe(true);
    expect(webPushSettings({ WEB_PUSH_DISABLED: "true" }).enabled).toBe(false);
  });
});

describe("Mailchimp client", () => {
  it("adds a new reader as pending (double opt-in) with the key only in the auth header", async () => {
    const mc = fakeMailchimp(() => ({ status: 200, json: { status: "pending" } }));
    expect(await subscribe(cfg, " Reader@Example.com ", { tags: ["website"], fetchImpl: mc.fetchImpl })).toBe("pending");
    expect(mc.calls[0]).toMatchObject({ method: "POST", url: "https://us21.api.mailchimp.com/3.0/lists/a1b2c3d4e5/members", body: { email_address: "Reader@Example.com", status: "pending", tags: ["website"] } });
    expect(mc.calls[0]!.url).not.toContain(KEY);
    expect(Buffer.from(mc.calls[0]!.auth.replace("Basic ", ""), "base64").toString()).toBe(`moks-cms:${KEY}`);
  });

  it("asks a reader who unsubscribed to confirm again, and leaves a subscribed reader alone", async () => {
    for (const [status, patched] of [["unsubscribed", true], ["subscribed", false]] as const) {
      const mc = fakeMailchimp((c) => (c.method === "POST" ? { status: 400, json: { title: "Member Exists", status: 400 } } : { status: 200, json: { status } }));
      expect(await subscribe(cfg, "r@example.com", { fetchImpl: mc.fetchImpl })).toBe("already");
      expect(mc.calls.some((c) => c.method === "PATCH" && c.url.endsWith(`/members/${memberHash("r@example.com")}`))).toBe(patched);
    }
  });

  it("reports an address Mailchimp refuses as invalid, and other errors without the key", async () => {
    const bad = fakeMailchimp(() => ({ status: 400, json: { title: "Invalid Resource", detail: "looks fake" } }));
    expect(await subscribe(cfg, "x@example.com", { fetchImpl: bad.fetchImpl })).toBe("invalid");
    const down = fakeMailchimp(() => ({ status: 503, json: { title: "Service Unavailable" } }));
    const err = await subscribe(cfg, "x@example.com", { fetchImpl: down.fetchImpl }).catch((e) => e);
    expect(err).toBeInstanceOf(MailchimpError);
    expect(err.permanent).toBe(false);
    expect(String(err.message)).not.toContain(KEY);
  });

  it("creates a campaign to the audience and sends it only when asked", async () => {
    const mc = fakeMailchimp((c) => (c.url.endsWith("/campaigns") ? { status: 200, json: { id: "c1", web_id: 42 } } : { status: 204 }));
    const c = await createCampaign(cfg, { title: "Site: Post", subject: "Post", previewText: "About", fromName: "Site", replyTo: "me@example.com" }, mc.fetchImpl);
    expect(c).toEqual({ id: "c1", webId: 42 });
    expect(mc.calls[0]!.body).toMatchObject({ type: "regular", recipients: { list_id: "a1b2c3d4e5" }, settings: { subject_line: "Post", reply_to: "me@example.com" } });
    await sendCampaign(cfg, "c1", mc.fetchImpl);
    expect(mc.calls[1]).toMatchObject({ method: "POST", url: "https://us21.api.mailchimp.com/3.0/campaigns/c1/actions/send" });
    expect(campaignUrl(cfg, 42)).toBe("https://us21.admin.mailchimp.com/campaigns/edit?id=42");
  });

  it("writes an email with the unsubscribe link and escaped text", () => {
    const html = campaignHtml({ siteName: "Site", title: "Tom & <Jerry>", description: "d", url: "https://jithendar.com/blog/x" });
    expect(html).toContain("*|UNSUB|*");
    expect(html).toContain("*|LIST:ADDRESSLINE|*");
    expect(html).toContain("Tom &amp; &lt;Jerry&gt;");
    expect(html).not.toContain("<Jerry>");
  });
});

describe("when a post goes live", () => {
  const row = (over: Record<string, unknown> = {}) =>
    ({ id: "p", collection: "blog", status: "published", publishedAt: new Date(Date.UTC(2026, 11, 11, 10)), deletedAt: null, noindex: false, ...over }) as never;
  const now = Date.UTC(2026, 11, 11, 11);

  it("announces only the first time a blog or news post becomes visible, recently dated", () => {
    expect(goesLive(null, row(), now)).toBe(true);
    expect(goesLive(row({ status: "draft" }), row(), now)).toBe(true);
    expect(goesLive(row(), row(), now)).toBe(false);
    expect(goesLive(null, row({ publishedAt: new Date(now + 3600_000) }), now)).toBe(false);
    expect(announceable(row(), now)).toBe(true);
    expect(announceable(row({ collection: "projects" }), now)).toBe(false);
    expect(announceable(row({ noindex: true }), now)).toBe(false);
    expect(announceable(row({ publishedAt: new Date(now - 3 * 86_400_000) }), now)).toBe(false);
  });
});

describe("announcing (database)", () => {
  const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
  const base = {
    collection: "blog",
    title: "A post announced to readers when it goes live",
    description: "A description that is comfortably longer than fifty characters for the schema.",
    body: "## Hello\n\nBody text.",
    category: "kubernetes",
    tags: ["GitOps"],
    contentType: "tutorial",
    status: "draft",
  };
  let db: Db;

  beforeEach(async () => {
    vi.stubEnv("CONTENT_DIR", "");
    delete process.env.CONTENT_DIR;
    db = await freshDb();
    await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
    await db.insert(schema.authorProfile).values({ userId: "admin", slug: "jithendar-dharmapuri", displayName: "Admin" });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    setDbForTests(undefined);
  });

  it("records nothing to send when both channels are off, so switching one on later never announces old posts", async () => {
    vi.stubEnv("WEB_PUSH_DISABLED", "true");
    const post = await publishPost(admin, (await createPost(admin, { ...base, slug: "quiet-post" })).id, {});
    const [ann] = await db.select().from(schema.postAnnouncement).where(eq(schema.postAnnouncement.postId, post.id));
    expect(ann?.status).toBe("skipped");
    expect(await db.select().from(schema.job)).toHaveLength(0);
  });

  it("queues one job when a post is published, prepares a draft campaign and notifies browsers", async () => {
    vi.stubEnv("MAILCHIMP_API_KEY", KEY);
    vi.stubEnv("MAILCHIMP_AUDIENCE_ID", "a1b2c3d4e5");
    vi.stubEnv("NEWSLETTER_REPLY_TO", "me@example.com");
    const ua = createECDH("prime256v1");
    ua.generateKeys();
    await db.insert(schema.pushSubscription).values({ endpoint: "https://fcm.googleapis.com/fcm/send/one", p256dh: b64u.encode(ua.getPublicKey()), auth: b64u.encode(Buffer.alloc(16, 7)) });

    const draft = await createPost(admin, { ...base, slug: "announced-post" });
    const post = await publishPost(admin, draft.id, {});
    // Editing the live post later announces nothing more.
    await updatePost(admin, post.id, { ...base, slug: "announced-post", status: "published", version: post.version, title: `${base.title} (edited)` });
    expect(await queueAnnouncement(null, post)).toBe(false);
    const jobs = await db.select().from(schema.job);
    expect(jobs.filter((j) => j.kind === "post_announce")).toHaveLength(1);

    const calls: { method: string; url: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ method: init.method ?? "GET", url });
      if (url.endsWith("/campaigns")) return new Response(JSON.stringify({ id: "camp1", web_id: 7 }), { status: 200 });
      if (url.includes("api.mailchimp.com")) return new Response(null, { status: 204 });
      return new Response(null, { status: 201 });
    });
    await announcePostHandler({ postId: post.id });
    const [ann] = await db.select().from(schema.postAnnouncement).where(eq(schema.postAnnouncement.postId, post.id));
    expect(ann).toMatchObject({ status: "done", emailStatus: "draft", emailCampaignId: "camp1", emailWebId: "7", pushStatus: "sent", pushSent: 1 });
    expect(calls.some((c) => c.url.endsWith("/actions/send"))).toBe(false);
    expect(calls.filter((c) => c.url.startsWith("https://fcm.googleapis.com"))).toHaveLength(1);

    // Running again (a retried job) changes nothing.
    calls.length = 0;
    await announcePostHandler({ postId: post.id });
    expect(calls).toHaveLength(0);
  });

  it("keeps the campaign it created when Mailchimp fails midway, and sends when sending is on", async () => {
    vi.stubEnv("MAILCHIMP_API_KEY", KEY);
    vi.stubEnv("MAILCHIMP_AUDIENCE_ID", "a1b2c3d4e5");
    vi.stubEnv("NEWSLETTER_REPLY_TO", "me@example.com");
    vi.stubEnv("NEWSLETTER_CAMPAIGNS", "send");
    const post = await publishPost(admin, (await createPost(admin, { ...base, slug: "retried-post" })).id, {});
    let fail = true;
    const created: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/campaigns")) {
        created.push(url);
        return new Response(JSON.stringify({ id: "camp2", web_id: 9 }), { status: 200 });
      }
      if (url.endsWith("/content") && fail) return new Response(JSON.stringify({ title: "Service Unavailable" }), { status: 503 });
      return new Response(null, { status: 204 });
    });
    await expect(announcePostHandler({ postId: post.id })).rejects.toThrow(/Service Unavailable/);
    fail = false;
    await announcePostHandler({ postId: post.id });
    expect(created).toHaveLength(1);
    const [ann] = await db.select().from(schema.postAnnouncement).where(eq(schema.postAnnouncement.postId, post.id));
    expect(ann).toMatchObject({ status: "done", emailStatus: "sent", emailCampaignId: "camp2", pushStatus: "sent", pushSent: 0 });
  });

  it("with no Mailchimp keys yet, still notifies browsers and calls Mailchimp for nothing", async () => {
    const ua = createECDH("prime256v1");
    ua.generateKeys();
    await db.insert(schema.pushSubscription).values({ endpoint: "https://fcm.googleapis.com/fcm/send/two", p256dh: b64u.encode(ua.getPublicKey()), auth: b64u.encode(Buffer.alloc(16, 3)) });
    const post = await publishPost(admin, (await createPost(admin, { ...base, slug: "keyless-post" })).id, {});
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return new Response(null, { status: 201 });
    });
    await announcePostHandler({ postId: post.id });
    const [ann] = await db.select().from(schema.postAnnouncement).where(eq(schema.postAnnouncement.postId, post.id));
    expect(ann).toMatchObject({ status: "done", emailStatus: "off", pushStatus: "sent", pushSent: 1 });
    expect(urls.some((u) => u.includes("mailchimp"))).toBe(false);
  });
});
