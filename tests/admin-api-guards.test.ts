import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests } from "@/db";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * Admin redesign, Phase 9 (D-305 and after): the redesign moves and merges admin pages and adds API routes for them
 * (the Calendar workspace's rows and row details, Editorial Settings, Content Sources). Whatever moves, every route
 * under /api/admin keeps refusing a visitor who is not signed in, and a reader account (401, 403 or 404). tests/seo-intel-api.test.ts
 * checks seo, editorial and crewai in more detail (authors and demo accounts too); this covers every other area and
 * any area the redesign adds.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined, has: () => false }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {} }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const as = (role: "admin" | "author" | "user"): SessionUser => ({ id: role, name: role, email: `${role}@example.com`, role, emailVerified: true, image: null, sessionCreatedAt: new Date() });

const ADMIN_API = path.resolve(import.meta.dirname, "../src/app/api/admin");
const DETAILED = new Set(["seo", "editorial", "crewai"]);


function routeFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? routeFiles(path.join(dir, e.name)) : e.name === "route.ts" ? [path.join(dir, e.name)] : []));
}
const rel = (file: string) => path.relative(ADMIN_API, path.dirname(file));
const files = fs
  .readdirSync(ADMIN_API, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !DETAILED.has(e.name))
  .flatMap((e) => routeFiles(path.join(ADMIN_API, e.name)));
const REFUSED = [401, 403, 404];
const ID = "00000000-0000-4000-8000-000000000000";
const urlOf = (file: string) => `https://jithendar.com/api/admin/${rel(file).replace(/\[[^\]]+\]/g, ID)}`;
const PARAMS = { params: Promise.resolve(new Proxy({}, { get: (_t, k) => (typeof k === "string" ? ID : undefined) })) };

beforeEach(async () => {
  const db = await freshDb();
  await db.insert(schema.user).values([as("admin"), as("author"), as("user")].map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role })));
  currentUser = null;
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
});

describe("every other /api/admin route", () => {
  it("is found", () => expect(files.length).toBeGreaterThan(20));

  it.each(files.map((f) => [rel(f), f]))("%s refuses a visitor and a reader account", async (_name, file) => {
    const mod = (await import(file)) as Record<string, (req: Request, ctx: unknown) => Promise<Response>>;
    const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"].filter((m) => typeof mod[m] === "function");
    expect(methods.length).toBeGreaterThan(0);
    for (const method of methods) {
      const req = () => new Request(urlOf(file), { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(method === "GET" ? {} : { body: "{}" }) });
      for (const who of [null, as("user")]) {
        currentUser = who;
        // 401, 403 or 404 (some routes do not say that they exist); never an answer, a redirect or a crash.
        expect(REFUSED, `${method} ${who ? "reader" : "visitor"}`).toContain((await mod[method]!(req(), PARAMS)).status);
      }
    }
  });
});
