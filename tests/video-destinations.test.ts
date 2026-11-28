import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import type { Actor } from "@/lib/posts";
import { fakeR2 } from "./fake-r2";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/storage")>()), ...r2 }));

const { markdownToHtml } = await import("@/lib/mdx/html");
const { embedUrl } = await import("@/lib/mdx/shortcodes");
const { destinationStates, offeredDestinations } = await import("@/lib/video-destinations");

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const author: Actor = { id: "author", role: "author", label: "a@example.com" };
const other: Actor = { id: "other", role: "author", label: "o@example.com" };
const reader: Actor = { id: "reader", role: "user", label: "r@example.com" };
/** The smallest thing the type check accepts as an MP4: an ftyp box. */
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(32, 1)]);
const jsonReply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let db: Db;
beforeEach(async () => {
  r2.objects.clear();
  db = await freshDb();
  for (const a of [admin, author, other, reader]) await db.insert(schema.user).values({ id: a.id, name: a.id, email: a.label, role: a.role });
});
afterEach(() => setDbForTests(undefined));

describe("video destinations", () => {
  const ALL = {
    CF_STREAM_ENABLED: "true", CF_STREAM_ACCOUNT_ID: "a".repeat(32), CF_STREAM_API_TOKEN: "cf-token-0123456789abcdef", CF_STREAM_CUSTOMER_CODE: "abc123def456",
    MUX_ENABLED: "true", MUX_TOKEN_ID: "mux-token-id", MUX_TOKEN_SECRET: "mux-token-secret-0123456789",
    BUNNY_STREAM_ENABLED: "true", BUNNY_STREAM_LIBRARY_ID: "759", BUNNY_STREAM_API_KEY: "bunny-key-0123456789abcdef",
  };
  const CF_UID = "ea95132c15732419d526b5cae4c20c56";
  const BUNNY_GUID = "eb1c4f77-0cda-46be-b47d-1118ad7c2ffe";
  const MUX_PLAYBACK = "TXjw00EgPBPS6acv7gBUEJ14PEr5XNWOe";

  it("offers only destinations that are switched on and fully configured", () => {
    const ids = (env: Record<string, string>, r2 = true) => offeredDestinations(env, r2).map((d) => d.id);
    expect(ids({})).toEqual(["r2"]);
    expect(ids({}, false)).toEqual([]);
    expect(ids({ VIDEO_DEST_R2_DISABLED: "true" })).toEqual([]);
    expect(ids(ALL)).toEqual(["r2", "cloudflare-stream", "mux", "bunny-stream"]);
    expect(ids({ ...ALL, MUX_ENABLED: "" })).toEqual(["r2", "cloudflare-stream", "bunny-stream"]);
    // Switched on but a credential is missing: not offered, and the admin view says what is missing.
    expect(ids({ ...ALL, BUNNY_STREAM_API_KEY: "" })).toEqual(["r2", "cloudflare-stream", "mux"]);
    expect(destinationStates({ ...ALL, BUNNY_STREAM_API_KEY: "" }, true).find((d) => d.id === "bunny-stream")).toMatchObject({ enabled: true, ready: false, missing: ["BUNNY_STREAM_API_KEY"] });
  });

  /** Canned Cloudflare Stream, Mux and Bunny Stream APIs, recording what they were sent. */
  function services() {
    const calls: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body });
      if (url === `https://api.cloudflare.com/client/v4/accounts/${ALL.CF_STREAM_ACCOUNT_ID}/stream`) return jsonReply({ success: true, result: { uid: CF_UID } });
      if (url === `https://api.cloudflare.com/client/v4/accounts/${ALL.CF_STREAM_ACCOUNT_ID}/stream/copy`) return jsonReply({ success: true, result: { uid: CF_UID } });
      if (url.startsWith("https://api.cloudflare.com/")) return jsonReply({ success: true, result: {} });
      if (url === "https://api.mux.com/video/v1/assets") return jsonReply({ data: { id: "asset-1", status: "preparing", playback_ids: [{ id: MUX_PLAYBACK, policy: "public" }] } }, 201);
      if (url === "https://video.bunnycdn.com/library/759/videos") return jsonReply({ guid: BUNNY_GUID, title: "x" });
      if (url === `https://video.bunnycdn.com/library/759/videos/${BUNNY_GUID}`) return jsonReply({ success: true, message: "OK" });
      return new Response("not found", { status: 404 });
    });
    return { calls, fetchImpl };
  }

  it("sends an uploaded video on from the media library, only to a destination that is switched on", async () => {
    const { publishMediaVideo } = await import("@/lib/video-publish");
    const mediaId = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const storageKey = "jithendar/www/media/videos/2026/11/demo.mp4";
    r2.objects.set(storageKey, { body: MP4, contentType: "video/mp4" });
    await db.insert(schema.media).values({ id: mediaId, filename: "demo.mp4", contentType: "video/mp4", storageKey, storageBackend: "r2", kind: "videos", sizeBytes: MP4.length, title: "Demo clip", uploadedBy: "author" });
    const { calls, fetchImpl } = services();
    await expect(publishMediaVideo(author, mediaId, "mux", { env: {}, fetchImpl })).rejects.toMatchObject({ status: 400 });
    await expect(publishMediaVideo(author, mediaId, "r2", { env: ALL, fetchImpl })).rejects.toMatchObject({ status: 400 });
    await expect(publishMediaVideo(other, mediaId, "mux", { env: ALL, fetchImpl })).rejects.toMatchObject({ status: 404 });
    await expect(publishMediaVideo(reader, mediaId, "mux", { env: ALL, fetchImpl })).rejects.toMatchObject({ status: 403 });
    expect(fetchImpl).not.toHaveBeenCalled();

    const mux = await publishMediaVideo(author, mediaId, "mux", { env: ALL, fetchImpl });
    expect(mux).toMatchObject({ destination: "mux", src: `https://player.mux.com/${MUX_PLAYBACK}` });
    expect(JSON.parse(String(calls[0]!.body)).inputs[0].url).toMatch(/^https:\/\/r2\.test\/.*media\/videos/);

    const bunny = await publishMediaVideo(admin, mediaId, "bunny-stream", { env: ALL, fetchImpl });
    expect(bunny.src).toBe(`https://iframe.mediadelivery.net/embed/759/${BUNNY_GUID}`);
    expect(calls.at(-1)).toMatchObject({ method: "PUT" });

    // The file stays in the media library, with the player addresses noted on it.
    expect(r2.objects.has(storageKey)).toBe(true);
    const [row] = await db.select().from(schema.media);
    expect(row!.description).toContain(`Also on Mux: https://player.mux.com/${MUX_PLAYBACK}`);
    expect(row!.description).toContain("Also on Bunny Stream: ");
  });

  it("embeds only the three players, keeping just the playback switches", async () => {
    expect(embedUrl(`https://customer-abc123def456.cloudflarestream.com/${CF_UID}/iframe?autoplay=true&evil=1`)).toBe(`https://customer-abc123def456.cloudflarestream.com/${CF_UID}/iframe?autoplay=true`);
    expect(embedUrl(`https://player.mux.com/${MUX_PLAYBACK}?autoplay=muted&loop=true`)).toBe(`https://player.mux.com/${MUX_PLAYBACK}?autoplay=muted&loop=true`);
    expect(embedUrl(`https://player.mediadelivery.net/embed/759/${BUNNY_GUID}`)).toBe(`https://player.mediadelivery.net/embed/759/${BUNNY_GUID}`);
    expect(embedUrl(`https://customer-abc123def456.cloudflarestream.com.evil.example/${CF_UID}/iframe`)).toBeNull();
    expect(embedUrl("https://player.mux.com/../x")).toBeNull();
    const html = await markdownToHtml(`::embed{src="https://player.mux.com/${MUX_PLAYBACK}?autoplay=muted&loop=true&muted=true" title="Demo" ratio="9:16"}`);
    expect(html).toContain('class="media-frame ratio-9-16"');
    expect(html).toMatch(/allow="autoplay; /);
  });
});

describe("::video loop", () => {
  it("plays muted, by itself and repeating, and keeps the controls", async () => {
    const src = "/media/0f8fad5b-d9cb-469f-a165-70867728950e/demo.mp4";
    const html = await markdownToHtml(`::video{src="${src}" loop="true"}`);
    expect(html).toMatch(/<video [^>]*controls/);
    for (const attribute of ["autoplay", "muted", "loop", "playsinline"]) expect(html).toMatch(new RegExp(`<video [^>]*\\b${attribute}\\b`));
    expect(await markdownToHtml(`::video{src="${src}"}`)).not.toMatch(/autoplay|muted/);
  });
});
