import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { createApiKey } from "@/lib/api-keys";
import type { Actor } from "@/lib/posts";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

const { claimRevision } = await import("@/lib/editorial/claim-pilot");
const submitRoute = await import("@/app/api/v1/lab/evidence/route");
const ticketRoute = await import("@/app/api/v1/lab/evidence/drafts/[draftId]/route");

/** KAN-252 (D-452): the desktop's key is admin-only, carries no other scope, and reaches only the evidence routes. */

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const author: Actor = { id: "author", role: "author", label: "a@example.com" };
const BODY = "# A harmless experiment\n\nprint(42)";

const req = (url: string, token: string, init: { method?: string; body?: unknown } = {}) =>
  new Request(`https://jithendar.com${url}`, {
    method: init.method ?? "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });

let db: Db;
let draftId: string;
beforeEach(async () => {
  vi.stubEnv("LAB_EVIDENCE_COUNTERSIGN_KEY", "e".repeat(40));
  db = await freshDb();
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
    { id: "author", name: "A", email: "a@example.com", role: "author" },
  ]);
  const [p] = await db
    .insert(schema.post)
    .values({ collection: "blog", slug: "harmless", title: "Harmless", description: "A description long enough for the post table to accept it in this test of desktop Lab evidence.", category: "programming", tags: [], contentType: "tutorial", authorId: "admin", body: "x", status: "draft" })
    .returning();
  draftId = rowsOf<{ id: string }>(
    await db.execute(sql`insert into seo_drafts (article_id, collection, status, base_version, base_snapshot, document) values (${p!.id}, 'blog', 'ready_for_review', 1, '{}'::jsonb, ${JSON.stringify({ body_mdx: BODY })}::jsonb) returning id::text as id`),
  )[0]!.id;
}, 60_000);
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
});

describe("desktop evidence API (KAN-252)", () => {
  it("lets only an admin create the key, and only on its own", async () => {
    await expect(createApiKey(author, { name: "desktop", scopes: ["lab:evidence-submit"] })).rejects.toMatchObject({ status: 403 });
    await expect(createApiKey(admin, { name: "desktop", scopes: ["lab:evidence-submit", "posts:write"] })).rejects.toMatchObject({ status: 400 });
    await expect(createApiKey(admin, { name: "desktop", scopes: ["lab:evidence-submit"] })).resolves.toMatchObject({ key: expect.stringMatching(/^jk_/) });
  });

  it("answers the revision ticket and accepts a run with the evidence key, and refuses other keys", async () => {
    const key = (await createApiKey(admin, { name: "desktop", scopes: ["lab:evidence-submit"] })).key;
    const writer = (await createApiKey(admin, { name: "writer", scopes: ["posts:write"] })).key;
    const t = await ticketRoute.GET(req(`/api/v1/lab/evidence/drafts/${draftId}`, key, { method: "GET" }), { params: Promise.resolve({ draftId }) });
    expect(t.status).toBe(200);
    const ticket = ((await t.json()) as { data: { revision: string; open: boolean } }).data;
    expect(ticket).toMatchObject({ revision: claimRevision(BODY), open: true });
    expect((await ticketRoute.GET(req(`/api/v1/lab/evidence/drafts/${draftId}`, writer, { method: "GET" }), { params: Promise.resolve({ draftId }) })).status).toBe(403);
    expect((await ticketRoute.GET(req(`/api/v1/lab/evidence/drafts/${randomUUID()}`, key, { method: "GET" }), { params: Promise.resolve({ draftId: randomUUID() }) })).status).toBe(404);

    const now = Date.now();
    const body = {
      draftId,
      revision: ticket.revision,
      run: { id: randomUUID(), title: "Print 42 with Python", startedAt: new Date(now - 60_000).toISOString(), finishedAt: new Date(now - 30_000).toISOString(), os: "ubuntu-24.04", arch: "amd64", tools: { python: "3.12.3" } },
      items: [{ command: "python3 -c 'print(42)'", output: "42\n", exitCode: 0, timedOut: false }],
    };
    expect((await submitRoute.POST(req("/api/v1/lab/evidence", writer, { body }))).status).toBe(403);
    const ok = await submitRoute.POST(req("/api/v1/lab/evidence", key, { body }));
    expect(ok.status).toBe(201);
    expect(((await ok.json()) as { data: { ok: boolean; replay: boolean } }).data).toMatchObject({ ok: true, replay: false });
    const again = await submitRoute.POST(req("/api/v1/lab/evidence", key, { body }));
    expect(((await again.json()) as { data: { replay: boolean } }).data.replay).toBe(true);
    const wrong = await submitRoute.POST(req("/api/v1/lab/evidence", key, { body: { ...body, run: { ...body.run, id: randomUUID() }, revision: claimRevision("old") } }));
    expect(wrong.status).toBe(422);
    expect(((await wrong.json()) as { error: { issues: string[] } }).error.issues[0]).toBe("revision changed");
    expect((await submitRoute.POST(req("/api/v1/lab/evidence", key, { body: { draftId } }))).status).toBe(400);
    vi.stubEnv("LAB_EVIDENCE_INGEST", "off");
    expect((await submitRoute.POST(req("/api/v1/lab/evidence", key, { body }))).status).toBe(503);
  });
});
