import { createHash, randomBytes } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import type { ApiAuth } from "@/lib/api-keys";
import { PostError } from "@/lib/posts";
import { getRedis } from "@/lib/redis";

/**
 * The MOKS Lab runner registry (KAN-190, D-404, docs/engineering/lab-runner-protocol.md section 2).
 *
 * The runner on the linux-lab VPS registers once with an enrolment key (an API key with the scope lab:runner-enroll)
 * and gets its own credential, `lr_…`, which is shown once and stored only as a SHA-256 hash. With it the runner sends
 * heartbeats, reads its own record and unregisters. That credential can do nothing else on the site. There is one
 * runner: registering the same name again replaces its credential, another name is refused while one is registered.
 */

export const HEARTBEAT_SECONDS = 30;
export const MAX_BODY_BYTES = 64 * 1024;
const RATE_PER_MINUTE = 30;
const CREDENTIAL_RE = /^Bearer\s+(lr_[A-Za-z0-9_-]{43})$/;

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const text = (max: number) => z.string().trim().max(max);

const capability = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,63}$/),
  ok: z.boolean(),
  detail: text(200).default(""),
  version: text(40).optional(),
});

const host = z
  .object({
    os: text(80).default(""),
    kernel: text(80).default(""),
    arch: text(20).default(""),
    cpus: z.number().int().min(0).max(4096).default(0),
    memoryBytes: z.number().int().min(0).max(2 ** 50).default(0),
    diskFreeBytes: z.number().int().min(0).max(2 ** 53).default(0),
  })
  .strict();

const registerInput = z
  .object({
    name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/, "name must be 2 to 40 lowercase letters, digits or hyphens"),
    version: text(40).min(1),
    capabilities: z.array(capability).max(64).default([]),
    host: host.prefault({}),
  })
  .strict();

const heartbeatInput = z
  .object({
    version: text(40).min(1),
    state: z.enum(["active", "paused"]),
    capabilities: z.array(capability).max(64).optional(),
    host: host.optional(),
  })
  .strict();

export type LabRunnerRow = typeof schema.labRunner.$inferSelect;

/** Parse a JSON body of at most 64 KiB; 413 when larger, 400 when not JSON. */
export async function readJson(request: Request): Promise<unknown> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) throw new PostError("The body is larger than 64 KiB.", 413);
  const raw = await request.text();
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) throw new PostError("The body is larger than 64 KiB.", 413);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new PostError("The body is not JSON.", 400);
  }
}

function parse<T>(input: z.ZodType<T>, raw: unknown): T {
  const out = input.safeParse(raw);
  if (!out.success) throw new PostError("The body is not valid.", 400, out.error.issues.slice(0, 10).map((i) => `${i.path.join(".") || "body"}: ${i.message}`));
  return out.data;
}

function publicView(row: LabRunnerRow) {
  return {
    runnerId: row.id,
    name: row.name,
    status: row.status,
    version: row.version,
    registeredAt: row.registeredAt.toISOString(),
    lastHeartbeatAt: row.lastHeartbeatAt?.toISOString() ?? null,
    capabilities: row.capabilities,
  };
}

/** POST /api/v1/lab/runners/register with an enrolment key. */
export async function registerRunner(auth: ApiAuth, raw: unknown) {
  if (!auth.scopes.includes("lab:runner-enroll")) throw new PostError("This key lacks the lab:runner-enroll scope.", 403);
  const input = parse(registerInput, raw);
  const credential = `lr_${randomBytes(32).toString("base64url")}`;
  const db = await getDb();
  const row = await db.transaction(async (tx) => {
    const [other] = await tx
      .select({ name: schema.labRunner.name })
      .from(schema.labRunner)
      .where(and(ne(schema.labRunner.status, "unregistered"), ne(schema.labRunner.name, input.name)))
      .limit(1);
    if (other) throw new PostError(`Another runner (${other.name}) is registered. Unregister it first.`, 409);
    const values = {
      status: "active",
      credentialHash: hash(credential),
      credentialPrefix: credential.slice(0, 10),
      version: input.version,
      capabilities: input.capabilities,
      host: input.host,
      registeredBy: auth.actor.id,
      registeredAt: new Date(),
      lastHeartbeatAt: null,
      unregisteredAt: null,
    };
    const [saved] = await tx
      .insert(schema.labRunner)
      .values({ name: input.name, ...values })
      .onConflictDoUpdate({ target: schema.labRunner.name, set: values })
      .returning();
    return saved!;
  });
  await audit(auth.actor, "labrunner.register", row.id, { name: row.name, version: row.version, prefix: row.credentialPrefix }, { severity: "notice" });
  return { runnerId: row.id, name: row.name, credential, heartbeatSeconds: HEARTBEAT_SECONDS };
}

const memoryBuckets = new Map<string, { minute: number; n: number }>();

async function withinRateLimit(id: string): Promise<boolean> {
  const minute = Math.floor(Date.now() / 60_000);
  const redis = await getRedis();
  if (redis) {
    const k = `labrunner:${id}:${minute}`;
    const n = await redis.incr(k);
    if (n === 1) await redis.expire(k, 70);
    return n <= RATE_PER_MINUTE;
  }
  const b = memoryBuckets.get(id);
  if (!b || b.minute !== minute) {
    memoryBuckets.set(id, { minute, n: 1 });
    return true;
  }
  b.n += 1;
  return b.n <= RATE_PER_MINUTE;
}

/** Resolve `Authorization: Bearer lr_…` to the registered runner, or 401. */
export async function authenticateRunner(header: string | null): Promise<LabRunnerRow> {
  const credential = header?.match(CREDENTIAL_RE)?.[1];
  if (!credential) throw new PostError("Missing or malformed runner credential.", 401);
  const db = await getDb();
  const [row] = await db.select().from(schema.labRunner).where(eq(schema.labRunner.credentialHash, hash(credential)));
  if (!row || row.status === "unregistered") throw new PostError("Unknown or revoked runner credential.", 401);
  if (!(await withinRateLimit(row.id))) throw new PostError("Rate limit exceeded (30 requests per minute per runner).", 429);
  return row;
}

/** POST /api/v1/lab/runner/heartbeat */
export async function heartbeat(runner: LabRunnerRow, raw: unknown) {
  const input = parse(heartbeatInput, raw);
  const db = await getDb();
  const [row] = await db
    .update(schema.labRunner)
    .set({
      status: input.state,
      version: input.version,
      lastHeartbeatAt: new Date(),
      ...(input.capabilities ? { capabilities: input.capabilities } : {}),
      ...(input.host ? { host: input.host } : {}),
    })
    .where(and(eq(schema.labRunner.id, runner.id), ne(schema.labRunner.status, "unregistered")))
    .returning();
  if (!row) throw new PostError("Unknown or revoked runner credential.", 401);
  if (row.status !== runner.status) {
    await audit({ id: null, label: `runner:${row.name}` }, `labrunner.${row.status === "paused" ? "pause" : "resume"}`, row.id);
  }
  return { runnerId: row.id, name: row.name, status: row.status, heartbeatSeconds: HEARTBEAT_SECONDS, serverTime: new Date().toISOString() };
}

/** GET /api/v1/lab/runner/self */
export function self(runner: LabRunnerRow) {
  return publicView(runner);
}

/** POST /api/v1/lab/runner/unregister: the credential stops working at once. */
export async function unregister(runner: LabRunnerRow) {
  const db = await getDb();
  await db
    .update(schema.labRunner)
    .set({ status: "unregistered", unregisteredAt: new Date(), credentialHash: `revoked:${runner.id}:${randomBytes(8).toString("hex")}` })
    .where(eq(schema.labRunner.id, runner.id));
  await audit({ id: null, label: `runner:${runner.name}` }, "labrunner.unregister", runner.id, { name: runner.name }, { severity: "notice" });
}
