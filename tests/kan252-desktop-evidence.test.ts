import { createHash, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { migrateDb } from "@/db/migrate";

vi.mock("server-only", () => ({}));

const { submitDesktopEvidence, desktopDraftTicket, desktopEvidenceForDraft, watermarkWith, WatermarkUnavailable, MediaUnreadable, DesktopEvidenceInvalid, requestSha256 } = await import("@/lib/lab/desktop-evidence");
const { checkSignedEvidence, countersignKey, signedEnvironmentLabel, parseEnvelope } = await import("@/lib/lab/signed-evidence");
const { evidenceRows, LabEvidenceUnavailable } = await import("@/lib/lab/evidence-ingest");
const { claimRevision } = await import("@/lib/editorial/claim-pilot");
const { DEFAULT_BRAND } = await import("@/lib/lab-brand/settings");

/**
 * KAN-252 (D-452): evidence from the worker-4 Lab desktop bound to the exact draft revision. Wrong draft or revision,
 * replay, malformed media, sensitive content and the MOKS-Labs watermark, and how a stale run reads.
 */

const NOW = new Date("2026-12-18T08:00:00Z");
const ENV = { LAB_EVIDENCE_COUNTERSIGN_KEY: "d".repeat(40) };
const BODY = "# Python vs Go\n\nA small benchmark.";
const ACTOR = { id: "admin", label: "api:jk_test" };
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

async function png(width = 640, height = 400) {
  return sharp({ create: { width, height, channels: 3, background: { r: 30, g: 30, b: 34 } } }).png().toBuffer();
}

describe("KAN-252 desktop evidence", () => {
  let pg: PGlite;
  let db: Db;
  let postId: string;
  let draftId: string;
  let uploads: { name: string; bytes: Buffer }[];

  // Stores the bytes it is given as a capture, as media storeUpload does (without R2).
  const upload = async (file: { name: string; bytes: Buffer }, alt: string, userId: string) => {
    uploads.push(file);
    const [r] = rowsOf<{ id: string }>(
      await db.execute(sql`insert into media (filename, content_type, storage_key, size_bytes, uploaded_by, checksum_sha256, context, alt)
        values (${file.name}, 'image/png', ${`k-${randomUUID()}`}, ${file.bytes.length}, ${userId}, ${sha(file.bytes)}, 'seo/captures', ${alt}) returning id::text as id`),
    );
    return { ok: true as const, id: r!.id, src: `/media/${r!.id}/${file.name}` };
  };
  const watermark = (b: Buffer) => watermarkWith(DEFAULT_BRAND, b);
  const deps = () => ({ db, now: NOW, env: ENV, upload, watermark });

  const submission = async (over: Record<string, unknown> = {}) => ({
    draftId,
    revision: claimRevision(BODY),
    run: { id: randomUUID(), title: "Python vs Go: hello world timings", startedAt: "2026-12-18T07:50:00Z", finishedAt: "2026-12-18T07:55:00Z", os: "ubuntu-24.04", arch: "amd64", tools: { python: "3.12.3", go: "1.23.4" } },
    items: [{ command: "python3 -c 'print(42)'", output: "42\n", exitCode: 0, timedOut: false }],
    media: [{ filename: "terminal.png", alt: "Terminal showing the run's output", mimeType: "image/png", data: (await png()).toString("base64"), checked: true }],
    ...over,
  });

  beforeEach(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema }) as unknown as Db;
    await migrateDb(db);
    uploads = [];
    await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
    const [p] = await db
      .insert(schema.post)
      .values({ collection: "blog", slug: "python-vs-go", title: "Python vs Go", description: "A description long enough for the post table to accept it in this test of desktop Lab evidence.", category: "programming", tags: [], contentType: "tutorial", authorId: "admin", body: "x", status: "draft" })
      .returning();
    postId = p!.id;
    draftId = rowsOf<{ id: string }>(
      await db.execute(sql`insert into seo_drafts (article_id, collection, status, base_version, base_snapshot, document) values (${postId}, 'blog', 'ready_for_review', 1, '{}'::jsonb, ${JSON.stringify({ body_mdx: BODY })}::jsonb) returning id::text as id`),
    )[0]!.id;
  }, 60_000);
  afterEach(async () => {
    await pg.close();
  });

  const rows = async () => rowsOf<{ status: string; reason: string | null; envelope: Record<string, unknown> }>(await db.execute(sql`select status, reason, envelope from lab_signed_evidence order by created_at`));

  it("answers a draft's revision ticket without its text", async () => {
    const t = await desktopDraftTicket(draftId, { db });
    expect(t).toEqual({ draftId, articleId: postId, title: "Python vs Go", status: "ready_for_review", open: true, revision: claimRevision(BODY) });
    expect(await desktopDraftTicket(randomUUID(), { db })).toBeNull();
    expect(await desktopDraftTicket("not-a-uuid", { db })).toBeNull();
  });

  it("accepts a fresh run for the exact revision, watermarked and countersigned, bound to the draft and run", async () => {
    const input = await submission();
    const r = await submitDesktopEvidence(ACTOR, input, deps());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.replay).toBe(false);
    expect(r.revision).toBe(claimRevision(BODY));
    // Only the watermarked copy was stored: different bytes, larger, and it is what the media row checksums.
    expect(uploads).toHaveLength(1);
    const original = Buffer.from((input.media as { data: string }[])[0]!.data, "base64");
    expect(sha(uploads[0]!.bytes)).not.toBe(sha(original));
    expect(r.media[0]!.sha256).toBe(sha(uploads[0]!.bytes));
    const [row] = await rows();
    expect(row!.status).toBe("accepted");
    const env = row!.envelope as Record<string, unknown> & { revision: { sha256: string }; run: { id: string }; job: { uid: string }; subject: { revision_id: string; article_id: string } };
    expect(env.target).toBe("worker-4-desktop");
    expect(env.source).toBe("desktop");
    expect(env.attestation).toBe("operator");
    expect(env.revision.sha256).toBe(claimRevision(BODY));
    expect(env.job.uid).toBe(`desktop:${input.run.id}`);
    expect(env.subject).toEqual({ article_id: postId, revision_id: draftId });
    expect(parseEnvelope(env)).not.toBeNull();
    // A reader accepts it only for the draft's revision now.
    const stored = (await evidenceRows([r.evidenceId], db)).get(r.evidenceId)!;
    const record = { lab_evidence_id: r.evidenceId, command: "python3 -c 'print(42)'", output: "42\n", mode: "desktop" };
    const base = { now: NOW, articleId: postId, revisionIds: new Set([draftId]) };
    const key = countersignKey(ENV);
    const ok = checkSignedEvidence(record, stored, key, { ...base, draftRevisions: new Map([[draftId, claimRevision(BODY)]]) });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(signedEnvironmentLabel(ok.facts)).toMatch(/site owner on the MOKS Lab desktop/);
    // Public pages pass no draft revision: desktop evidence never counts there.
    expect(checkSignedEvidence(record, stored, key, base)).toEqual({ ok: false, reason: "for another revision" });
    // Nor after the draft changed.
    expect(checkSignedEvidence(record, stored, key, { ...base, draftRevisions: new Map([[draftId, claimRevision(BODY + "!")]]) })).toEqual({ ok: false, reason: "for another revision" });
  });

  it("refuses a run for another revision or another draft, or a draft that is no longer open", async () => {
    const stale = await submitDesktopEvidence(ACTOR, await submission({ revision: claimRevision("an older body") }), deps());
    expect(stale).toMatchObject({ ok: false, reason: "revision changed" });
    const other = await submitDesktopEvidence(ACTOR, await submission({ draftId: randomUUID() }), deps());
    expect(other).toMatchObject({ ok: false, reason: "draft not found" });
    await db.execute(sql`update seo_drafts set status = 'published' where id = ${draftId}::uuid`);
    expect(await submitDesktopEvidence(ACTOR, await submission(), deps())).toMatchObject({ ok: false, reason: "draft not open" });
    expect(uploads).toHaveLength(0);
    const stored = await rows();
    expect(stored.map((r) => r.status)).toEqual(["rejected", "rejected", "rejected"]);
    // Refused rows keep hashes only.
    expect(JSON.stringify(stored[0]!.envelope)).not.toContain("print(42)");
  });

  it("is idempotent for the same request, and refuses a different request for the same run", async () => {
    const input = await submission();
    const a = await submitDesktopEvidence(ACTOR, input, deps());
    const b = await submitDesktopEvidence(ACTOR, input, deps());
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(b.replay).toBe(true);
    expect(b.evidenceId).toBe(a.evidenceId);
    expect(uploads).toHaveLength(1);
    const changed = { ...input, items: [{ command: "python3 -c 'print(43)'", output: "43\n", exitCode: 0, timedOut: false }] };
    expect(requestSha256(changed as never)).not.toBe(requestSha256(input as never));
    expect(await submitDesktopEvidence(ACTOR, changed, deps())).toMatchObject({ ok: false, reason: "replayed" });
    expect((await rows()).filter((r) => r.status === "accepted")).toHaveLength(1);
  });

  it("refuses malformed media, unchecked media and whole-desktop screenshots, and stores nothing of them", async () => {
    const garbage = await submission({ media: [{ filename: "run.png", alt: "The run", mimeType: "image/png", data: Buffer.from("not an image at all").toString("base64"), checked: true }] });
    expect(await submitDesktopEvidence(ACTOR, garbage, deps())).toMatchObject({ ok: false, reason: "media unreadable" });
    const unchecked = await submission({ media: [{ filename: "run.png", alt: "The run", mimeType: "image/png", data: (await png()).toString("base64"), checked: false }] });
    expect(await submitDesktopEvidence(ACTOR, unchecked, deps())).toMatchObject({ ok: false, reason: "media not checked" });
    const desktop = await submission({ media: [{ filename: "Screenshot From 2026-12-18 13-20-11.png", alt: "The run", mimeType: "image/png", data: (await png()).toString("base64"), checked: true }] });
    expect(await submitDesktopEvidence(ACTOR, desktop, deps())).toMatchObject({ ok: false, reason: "media not checked" });
    expect(uploads).toHaveLength(0);
    // Not a submission at all: refused before anything is stored.
    await expect(submitDesktopEvidence(ACTOR, { draftId, items: [] }, deps())).rejects.toBeInstanceOf(DesktopEvidenceInvalid);
    await expect(submitDesktopEvidence(ACTOR, { ...(await submission()), media: [{ filename: "../etc/passwd", alt: "x", mimeType: "image/png", data: "AA==", checked: true }] }, deps())).rejects.toBeInstanceOf(DesktopEvidenceInvalid);
    expect((await rows()).every((r) => r.status === "rejected")).toBe(true);
  });

  it("refuses credentials in commands, output or alt text, keeping hashes only", async () => {
    const secret = await submission({ items: [{ command: "export AWS_ACCESS_KEY_ID=AKIAABCDEFGHIJKLMNOP", output: "", exitCode: 0, timedOut: false }] });
    const r = await submitDesktopEvidence(ACTOR, secret, deps());
    expect(r).toMatchObject({ ok: false, reason: "sensitive content" });
    expect(uploads).toHaveLength(0);
    const [row] = await rows();
    expect(JSON.stringify(row!.envelope)).not.toContain("AKIA");
  });

  it("watermarks with the exact MOKS-Labs mark, and refuses when branding is paused or changed", async () => {
    const master = await png();
    const d = await watermarkWith(DEFAULT_BRAND, master);
    expect(d.sha256).toBe(sha(d.bytes));
    expect(sha(d.bytes)).not.toBe(sha(master));
    await expect(watermarkWith({ ...DEFAULT_BRAND, enabled: false }, master)).rejects.toBeInstanceOf(WatermarkUnavailable);
    await expect(watermarkWith({ ...DEFAULT_BRAND, text: "Someone else" }, master)).rejects.toBeInstanceOf(WatermarkUnavailable);
    await expect(watermarkWith(DEFAULT_BRAND, Buffer.from("nope"))).rejects.toBeInstanceOf(MediaUnreadable);
    const paused = await submitDesktopEvidence(ACTOR, await submission(), { ...deps(), watermark: (b: Buffer) => watermarkWith({ ...DEFAULT_BRAND, enabled: false }, b) });
    expect(paused).toMatchObject({ ok: false, reason: "watermark unavailable" });
    expect(uploads).toHaveLength(0);
  });

  it("refuses a stale run and one finished in the future", async () => {
    const old = await submission();
    (old.run as { finishedAt: string; startedAt: string }).finishedAt = "2026-12-18T01:00:00Z";
    (old.run as { finishedAt: string; startedAt: string }).startedAt = "2026-12-18T00:50:00Z";
    expect(await submitDesktopEvidence(ACTOR, old, deps())).toMatchObject({ ok: false, reason: "stale" });
    const future = await submission();
    (future.run as { finishedAt: string }).finishedAt = "2026-12-18T09:00:00Z";
    expect(await submitDesktopEvidence(ACTOR, future, deps())).toMatchObject({ ok: false, reason: "signed in the future" });
  });

  it("shows each run on the review page as current, stale after the draft changes, or refused with its reason", async () => {
    const a = await submitDesktopEvidence(ACTOR, await submission(), deps());
    expect(a.ok).toBe(true);
    await submitDesktopEvidence(ACTOR, await submission({ revision: claimRevision("older") }), deps());
    let view = await desktopEvidenceForDraft(draftId, { db, now: NOW, env: ENV });
    expect(view.currentRevision).toBe(claimRevision(BODY));
    expect(view.runs.map((r) => r.status).sort()).toEqual(["current", "rejected"]);
    const current = view.runs.find((r) => r.status === "current")!;
    expect(current.items[0]).toMatchObject({ command: "python3 -c 'print(42)'", output: "42\n", exitCode: 0 });
    expect(current.media[0]!.src).toMatch(/^\/media\//);
    await db.execute(sql`update seo_drafts set document = ${JSON.stringify({ body_mdx: BODY + "\n\nEdited." })}::jsonb where id = ${draftId}::uuid`);
    view = await desktopEvidenceForDraft(draftId, { db, now: NOW, env: ENV });
    expect(view.runs.find((r) => r.id === current.id)!.status).toBe("stale");
    // A tampered envelope fails the integrity check.
    await db.execute(sql`update lab_signed_evidence set envelope = jsonb_set(envelope, '{run,title}', '"changed"') where id = ${current.id}::uuid`);
    view = await desktopEvidenceForDraft(draftId, { db, now: NOW, env: ENV });
    expect(view.runs.find((r) => r.id === current.id)!.status).toBe("integrity");
    expect(view.runs.find((r) => r.status === "rejected")!.reason).toBe("revision changed");
  });

  it("stores nothing while LAB_EVIDENCE_INGEST=off, and accepts nothing without a countersign key", async () => {
    await expect(submitDesktopEvidence(ACTOR, await submission(), { ...deps(), env: { ...ENV, LAB_EVIDENCE_INGEST: "off" } })).rejects.toBeInstanceOf(LabEvidenceUnavailable);
    expect(await rows()).toHaveLength(0);
    expect(await submitDesktopEvidence(ACTOR, await submission(), { ...deps(), env: {} })).toMatchObject({ ok: false, reason: "no countersign key" });
  });
});
