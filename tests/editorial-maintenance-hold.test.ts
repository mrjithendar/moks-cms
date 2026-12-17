/**
 * D-439: content maintenance waits under the editorial emergency control's Drain and Stop (KAN-162, D-395). Check now
 * answers 409 "held" and the daily scan (legacy worker) is skipped: nothing is scanned, no Lab check is queued and no
 * correction goes to review. Back on Normal (or Human approval only) both run as before.
 *
 * - REAL: PostgreSQL (PGlite), the Check now route, the SEO job runner and its content_maintenance handler,
 *   lib/editorial/maintenance.ts and settings.ts (setMode).
 * - FAKED: the session (an admin) and the registry lookup (a newer release). No model, no network, no Lab.
 */
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined, has: () => false }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {} }));
const admin = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null } as unknown as SessionUser;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => admin, requireRole: async () => admin, requireUser: async () => admin }));
vi.mock("@/lib/editorial/release-versions", () => ({ releaseVersionsCallback: async () => ({ latest: { version: "2.32.3" } }) }));

const settingsLib = await import("@/lib/editorial/settings");
const m = await import("@/lib/editorial/maintenance");
const jobs = await import("@/lib/seo-intel/jobs");
await import("@/lib/seo-intel/handlers");

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
});
afterEach(() => setDbForTests(undefined));

const CMD = "pip install requests==2.31.0";
const BODY = ["Requests is the HTTP library most Python scripts start with. This walkthrough installs a pinned version.", "", "```bash", CMD, "```", ""].join("\n");

async function livePost() {
  const [p] = await db
    .insert(schema.post)
    .values({ collection: "blog", slug: "requests-pinned", title: "Pinning requests in Python", description: "Install a pinned requests release and check which version Python imports.", category: "kubernetes", tags: ["kubernetes"], contentType: "tutorial", authorId: "admin", body: BODY, status: "published", publishedAt: new Date("2026-12-01T00:00:00Z") })
    .returning();
  const [c] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_editorial_calendar (fingerprint, title, status, kind, post_id, brief, evidence) values ('t:requests', 'Pinning requests', 'published', 'editorial_idea', ${p!.id}, '{}'::jsonb, '[]'::jsonb) returning id`));
  const evidence = [{ id: "ev_1", via: "verify", mode: "sandbox", command: CMD, exit_code: 0, stdout: "Successfully installed requests-2.31.0\n", stderr: "", captured_at: "2026-12-01T00:00:00Z", run_id: "r" }];
  await db.execute(sql`insert into seo_drafts (article_id, collection, kind, status, base_version, base_snapshot, calendar_id, document)
    values (${p!.id}, 'blog', 'new_article', 'published', 1, '{}'::jsonb, ${c!.id}, ${JSON.stringify({ lab_evidence: evidence })}::jsonb)`);
  return p!.id;
}

const checkNow = async (id: string) =>
  (await import("@/app/api/admin/posts/[id]/maintenance/route")).POST(
    new Request(`https://jithendar.com/api/admin/posts/${id}/maintenance`, { method: "POST", headers: { origin: "https://jithendar.com", host: "jithendar.com" } }),
    { params: Promise.resolve({ id }) },
  );
const count = async (table: "seo_post_reverify" | "seo_post_maintenance" | "seo_post_maintenance_events", postId: string) =>
  Number(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from ${sql.raw(table)} where post_id = ${postId}`))[0]!.n);
const actor = { id: "admin", label: "admin@example.com" };

describe("content maintenance under the emergency control (D-439)", () => {
  for (const mode of ["drain", "stop"] as const) {
    it(`Check now waits under ${mode}: 409 held, nothing scanned, no Lab check queued`, async () => {
      const id = await livePost();
      await settingsLib.setMode(mode, 0, "incident", actor);
      const res = await checkNow(id);
      expect(res.status).toBe(409);
      const body = (await res.json()) as { code: string; error: string };
      expect(body.code).toBe("held");
      expect(body.error).toMatch(/emergency control is set to (Drain|Stop)/);
      expect(await count("seo_post_reverify", id)).toBe(0);
      expect(await count("seo_post_maintenance", id)).toBe(0);
      expect(await count("seo_post_maintenance_events", id)).toBe(0);
    });
  }

  it("Check now runs again once the mode is back to Normal, and under Human approval only", async () => {
    const id = await livePost();
    await settingsLib.setMode("drain", 0, "incident", actor);
    expect((await checkNow(id)).status).toBe(409);
    await settingsLib.setMode("approval_only", 1, "", actor);
    expect(await m.maintenanceHold()).toBeNull();
    await settingsLib.setMode("normal", 2, "", actor);
    const res = await checkNow(id);
    expect(res.status).toBe(200);
    expect(await count("seo_post_maintenance", id)).toBe(1);
    // The newer release is a dependency change: the commands are queued for the Lab, as before D-439.
    expect(rowsOf<{ requested_at: unknown }>(await db.execute(sql`select requested_at from seo_post_reverify where post_id = ${id}`))[0]?.requested_at).toBeTruthy();
  });

  it("the daily scan is skipped under Drain and Stop and runs on Normal", async () => {
    const id = await livePost();
    await settingsLib.setMode("stop", 0, "", actor);
    const held = await jobs.runSeoJob({ type: "content_maintenance", trigger: "manual" });
    expect(held.status).toBe("skipped");
    expect(String((held.detail as { held?: string }).held)).toMatch(/Stop/);
    expect(await count("seo_post_maintenance", id)).toBe(0);
    expect(await count("seo_post_reverify", id)).toBe(0);
    await settingsLib.setMode("normal", 1, "", actor);
    const ran = await jobs.runSeoJob({ type: "content_maintenance", trigger: "manual" });
    expect(ran.status).toBe("succeeded");
    expect(await count("seo_post_maintenance", id)).toBe(1);
  });
});
