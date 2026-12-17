import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { migrationsDir } from "@/db/migrate";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";
import { REGISTRY, SANDBOX } from "./lab-cloud-helpers";

/**
 * KAN-216 (D-421, migration 0131): publishing a verified experiment's code to the public repository, plus the Lab
 * Manager's media callback (KAN-215 follow-up). Every push here goes to a fake GitPublisher or a fake fetch: nothing
 * reaches GitHub, mrjithendar/moks-lab, R2, a cloud or linux-lab.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const pub = await import("@/lib/lab-experiments/publish/service");
const bundleLib = await import("@/lib/lab-experiments/publish/bundle");
const gitLib = await import("@/lib/lab-experiments/publish/git");
const media = await import("@/lib/lab-experiments/media/service");
const safety = await import("@/lib/lab-experiments/media/safety");
const bench = await import("@/lib/lab-experiments/benchmark/service");
const { compileSpec } = await import("@/lib/lab-experiments/spec");
const { createAccount, updateAccount } = await import("@/lib/lab-cloud/accounts");
const { submitPlan, approvePlan } = await import("@/lib/lab-cloud/approvals");
const { experimentSource } = await import("@/lib/lab-experiments/generator/stage");
const route = await import("@/app/api/admin/lab/experiments/[id]/publication/route");
const { handleCallback } = await import("@/lib/seo-agent/internal-server");
type RawRecord = import("@/lib/lab-experiments/benchmark/analysis").RawRecord;
type BenchmarkMatrix = import("@/lib/lab-experiments/benchmark/analysis").BenchmarkMatrix;
type BuildInfo = import("@/lib/lab-experiments/benchmark/analysis").BuildInfo;
type GitPublisher = import("@/lib/lab-experiments/publish/git").GitPublisher;

const DIR = path.resolve("tests/fixtures/lab-bench");
const RAW: RawRecord[] = readFileSync(path.join(DIR, "raw.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const RUN = JSON.parse(readFileSync(path.join(DIR, "run.json"), "utf8")) as { matrix: BenchmarkMatrix; build: BuildInfo };
const clone = () => RAW.map((r) => ({ ...r }));
const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const OWNER = { id: "owner", label: "owner@example.com" };
const LAB = { id: null, label: "lab:system" };
const EXP = "lambda-py-go-1";
const TEARDOWN_OWNER = "jithendar.owner@example.com"; // an email, so the bundle must withhold it
const PLAN = JSON.parse(readFileSync(path.resolve("tests/fixtures/lab-infra/minimal-lambda.json"), "utf8").replaceAll("exp-lambda-1", EXP)) as Record<string, unknown>;
const SHA = (c: string) => c.repeat(40);
const ENV = { LAB_PUBLISH_GITHUB_TOKEN: "test-token" } as Record<string, string | undefined>;

/** A GitPublisher that records calls; a push can be made to fail once. */
function fakeGit(over: Partial<GitPublisher> = {}) {
  const calls: { op: string; arg?: unknown }[] = [];
  let pr: { number: number; url: string; headSha: string; state: "open" | "closed"; merged: boolean; mergeSha: string | null } | null = null;
  const git: GitPublisher = {
    repo: gitLib.DEFAULT_REPO,
    checkAccess: async () => (calls.push({ op: "access" }), { ok: true, repo: gitLib.DEFAULT_REPO, defaultBranch: "main" }),
    push: async (input) => (calls.push({ op: "push", arg: input }), { headSha: SHA("a"), createdBranch: true, reused: false }),
    findOpenPr: async () => (calls.push({ op: "find" }), pr),
    openPr: async () => {
      calls.push({ op: "open" });
      pr = { number: 7, url: "https://github.com/mrjithendar/moks-lab/pull/7", headSha: SHA("a"), state: "open", merged: false, mergeSha: null };
      return pr;
    },
    getPr: async () => (calls.push({ op: "get" }), pr ?? { number: 7, url: "u", headSha: SHA("a"), state: "open", merged: false, mergeSha: null }),
    ...over,
  };
  return { git, calls, setPr: (p: typeof pr) => (pr = p) };
}

describe("bundle checks (KAN-216)", () => {
  const ctx = { accountRefs: [SANDBOX], stateBuckets: [`moks-lab-tfstate-${SANDBOX}`], stateKeys: [`experiments/${EXP}/terraform.tfstate`], withheld: [TEARDOWN_OWNER] };

  it("allows only the published layout and refuses state, plans, caches, variables, credentials and builds", () => {
    expect(bundleLib.pathFindings("README.md")).toEqual([]);
    expect(bundleLib.pathFindings("source/handlers/python/handler.py")).toEqual([]);
    expect(bundleLib.pathFindings("source/terraform/cells/001/main.tf")).toEqual([]);
    const codes = (p: string) => bundleLib.pathFindings(p).map((f) => f.code);
    expect(codes("source/terraform/cells/001/terraform.tfstate")).toContain("terraform_state");
    expect(codes("source/terraform/cells/001/plan.tfplan")).toContain("terraform_plan");
    expect(codes("source/terraform/.terraform/providers/x")).toContain("provider_cache");
    expect(codes("source/terraform/cells/001/prod.tfvars")).toContain("variables_file");
    expect(codes("source/.aws/credentials")).toContain("credentials_file");
    expect(codes("source/handlers/go/bootstrap.zip")).toContain("built_package");
    expect(codes("evidence/recording.webm")).toContain("large_media");
    expect(codes("notes.txt")).toEqual(["not_allowed"]);
  });

  it("finds account ids, state locations, the withheld owner and secrets in content", () => {
    const codes = (s: string) => bundleLib.contentFindings("README.md", s, ctx).map((f) => f.code);
    expect(codes(`role arn:aws:iam::${SANDBOX}:role/x`)).not.toEqual([]);
    expect(codes(`state in moks-lab-tfstate-${SANDBOX}`)).not.toEqual([]);
    expect(codes(`owner ${TEARDOWN_OWNER}`)).not.toEqual([]);
    expect(codes(`token ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4"}`)).not.toEqual([]);
    expect(codes("plain text about Lambda")).toEqual([]);
  });

  it("the digest depends on every path, mode and byte, not on order", () => {
    const a = [{ path: "README.md", content: "a" }, { path: "spec.json", content: "{}" }];
    expect(bundleLib.bundleDigest(a)).toBe(bundleLib.bundleDigest([...a].reverse()));
    expect(bundleLib.bundleDigest(a)).not.toBe(bundleLib.bundleDigest([a[0]!, { path: "spec.json", content: "{ }" }]));
    expect(bundleLib.bundleDigest(a)).not.toBe(bundleLib.bundleDigest([{ ...a[0]!, mode: "0755" as const }, a[1]!]));
  });
});

describe("publication (KAN-216)", () => {
  let db: Db;
  let runId: string;
  let summaryId: string;
  let accountId: string;

  beforeEach(async () => {
    db = await freshDb();
    await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
    currentUser = ADMIN;
    const a = await createAccount(OWNER, { name: "Sandbox A", provider: "aws", accountRef: SANDBOX, regions: ["eu-central-1"], scope: "team-a", trustRef: `arn:aws:iam::${SANDBOX}:role/moks-lab-broker` });
    accountId = (await updateAccount(OWNER, a.id, { action: "enable" }, REGISTRY)).id;
    const compiled = compileSpec({ recipeId: "aws-lambda-python-vs-go", experimentId: EXP, teardownOwner: TEARDOWN_OWNER, accountId }, new Date());
    if (!compiled.ok) throw new Error(compiled.problems.join("; "));
    await db.insert(schema.labExperiment).values({ experimentId: EXP, title: "Lambda Python vs Go", recipeId: "aws-lambda-python-vs-go", recipeVersion: 1, accountId, region: "eu-central-1", spec: compiled.spec as unknown as Record<string, unknown>, specDigest: compiled.digest, status: "queued", approvedDigest: compiled.digest, approvedBy: "owner@example.com", approvedAt: new Date(), queuedAt: new Date(), teardownOwner: TEARDOWN_OWNER, deadline: new Date(compiled.spec.deadline) });
    const src = (await experimentSource(EXP)).manifest.sourceDigest;
    const { approval } = await submitPlan(LAB, { accountId, region: "eu-central-1", experimentId: EXP, sourceDigest: src, plan: PLAN }, { registry: REGISTRY });
    await approvePlan(OWNER, approval.id, 60, { registry: REGISTRY });
    const now = new Date();
    const [r] = await db
      .insert(schema.labExperimentRun)
      .values({ experimentId: EXP, accountId, approvalId: approval.id, region: "eu-central-1", sourceDigest: src, stateBucket: `moks-lab-tfstate-${SANDBOX}`, stateKey: `experiments/${EXP}/terraform.tfstate`, leaseOwner: "w", leaseExpiresAt: now, phase: "completed", outcome: "succeeded", workloadStartedAt: now, verifiedAt: now, inventoryAfter: [], startedAt: new Date(now.getTime() - 60_000) })
      .returning();
    runId = r!.id;
    const rawId = (await bench.recordRaw(LAB, EXP, { runId, records: clone(), build: { ...RUN.build, sourceDigest: src } })).raw.id;
    summaryId = (await bench.analyseRaw(OWNER, EXP, { rawId })).summary.id;
  });
  afterEach(() => {
    setDbForTests(undefined);
  });

  const prepare = (deps: Parameters<typeof pub.preparePublication>[3] = {}) => pub.preparePublication(OWNER, EXP, { runId, summaryId }, { env: ENV, ...deps });
  const ready = async () => {
    const p = await prepare();
    expect(p.publication.findings).toEqual([]);
    expect(p.publication.status).toBe("ready");
    return p.publication;
  };
  const approved = async () => {
    const p = await ready();
    return pub.approvePublication(OWNER, EXP, { publicationId: p.id, digest: p.bundleDigest });
  };

  it("builds a bundle of the real generated source that passes every check and withholds the owner and account", async () => {
    const p = await ready();
    const { files } = await pub.publicationFiles(EXP, p.id);
    const paths = files.map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(["README.md", "TEARDOWN.md", "spec.json", "locks.json", "evidence.json", "reproduce.sh", "results/summary.json", "results/raw.jsonl", "source/manifest.json"]));
    const all = files.map((f) => f.content).join("\n");
    expect(all).not.toContain(TEARDOWN_OWNER);
    expect(all).not.toContain(SANDBOX);
    expect(all).not.toContain(accountId);
    expect(JSON.parse(files.find((f) => f.path === "spec.json")!.content)).toMatchObject({ teardownOwner: "withheld", target: { accountId: "withheld" } });
    expect(files.find((f) => f.path === "results/raw.jsonl")!.content).not.toMatch(/requestId/);
    expect(p.fileList.length).toBe(files.length);
    // Same bundle, same row.
    expect(await prepare()).toMatchObject({ replay: true, publication: { id: p.id } });
  });

  it("reproduce.sh passes from a clean checkout with fixtures only, and refuses a paid apply", async () => {
    const p = await ready();
    const { files } = await pub.publicationFiles(EXP, p.id);
    const dir = mkdtempSync(path.join(tmpdir(), "lab-pub-"));
    for (const f of files) {
      const to = path.join(dir, f.path);
      mkdirSync(path.dirname(to), { recursive: true });
      writeFileSync(to, f.content);
      if (f.mode === "0755") chmodSync(to, 0o755);
    }
    const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir } as unknown as NodeJS.ProcessEnv;
    const ok = spawnSync("bash", ["reproduce.sh"], { cwd: dir, env, encoding: "utf8", timeout: 60_000 });
    expect(ok.stderr + ok.stdout).not.toMatch(/Traceback/);
    expect(ok.status).toBe(0);
    const paid = spawnSync("bash", ["reproduce.sh", "apply"], { cwd: dir, env, encoding: "utf8" });
    expect(paid.status).toBe(2);
    expect(paid.stderr).toMatch(/billed AWS resources/);
    // A changed source file fails the check.
    const handler = files.find((f) => f.path.startsWith("source/handlers/python/") && f.path.endsWith(".py"))!;
    writeFileSync(path.join(dir, handler.path), handler.content + "\n# changed\n");
    expect(spawnSync("bash", ["reproduce.sh"], { cwd: dir, env, encoding: "utf8" }).status).not.toBe(0);
    execFileSync("rm", ["-rf", "--", dir]);
  });

  it("refuses an unverified run or an invalidated summary", async () => {
    await db.update(schema.labExperimentRun).set({ inventoryAfter: [{ id: "fn", type: "aws_lambda_function", region: "eu-central-1", experiment: EXP, ownership: "tagged" }] }).where(eq(schema.labExperimentRun.id, runId));
    await expect(prepare()).rejects.toMatchObject({ status: 409 });
    await db.update(schema.labExperimentRun).set({ inventoryAfter: [] }).where(eq(schema.labExperimentRun.id, runId));
    await bench.invalidateSummary(OWNER, EXP, { summaryId, reason: "Price list wrong" });
    await expect(prepare()).rejects.toMatchObject({ status: 409 });
  });

  it("blocks a bundle whose evidence link is broken", async () => {
    const stored = new Map<string, Buffer>();
    const storage = { put: async (k: string, b: Buffer) => void stored.set(k, b), del: async (k: string) => void stored.delete(k) };
    const { asset } = await media.renderSummaryChart(OWNER, EXP, { summaryId, metric: "billedMs", statistic: "p50", start: "warm" }, { storage, env: {} });
    const a = await media.approveAsset(OWNER, EXP, { assetId: asset.id }, { storage, env: {} });
    const url = async (k: string) => `https://media.example.com/${k}`;
    const missing = await prepare({ head: async () => null, publicUrl: url });
    expect(missing.publication.status).toBe("blocked");
    expect(missing.publication.findings.map((f) => f.code)).toContain("broken_evidence");
    await expect(pub.approvePublication(OWNER, EXP, { publicationId: missing.publication.id, digest: missing.publication.bundleDigest })).rejects.toMatchObject({ status: 409 });
    const resized = await prepare({ head: async () => ({ size: 1 }), publicUrl: url });
    expect(resized.publication.findings.map((f) => f.detail).join(" ")).toMatch(/bytes/);
    expect(resized.publication.id).toBe(missing.publication.id);
    const good = await prepare({ head: async (k) => ({ size: stored.get(k)!.length }), publicUrl: url });
    expect(good.publication.status).toBe("ready");
    const evidence = JSON.parse((await pub.publicationFiles(EXP, good.publication.id)).files.find((f) => f.path === "evidence.json")!.content);
    expect(JSON.stringify(evidence)).toContain(a.r2Key!);
    // The bundle links the branded copy and records the private original's hash, never the original itself (D-430).
    expect(evidence.media[0]).toMatchObject({ masterSha256: asset.sha256, brandVersion: 0 });
    expect(evidence.media[0].sha256).not.toBe(asset.sha256);
    expect([...stored.keys()].every((k) => !k.endsWith(`${asset.id}.svg`))).toBe(true);
  });

  it("approves only the digest the owner saw", async () => {
    const p = await ready();
    await expect(pub.approvePublication(OWNER, EXP, { publicationId: p.id, digest: "0".repeat(64) })).rejects.toMatchObject({ status: 409 });
    expect(await pub.approvePublication(OWNER, EXP, { publicationId: p.id, digest: p.bundleDigest })).toMatchObject({ status: "approved", approvedDigest: p.bundleDigest, approvedBy: "owner@example.com" });
  });

  it("is paused with LAB_PUBLISH=off", async () => {
    const p = await approved();
    const { git, calls } = fakeGit();
    await expect(pub.submitPublication(OWNER, EXP, { publicationId: p.id }, { env: { ...ENV, LAB_PUBLISH: "off" }, git })).rejects.toMatchObject({ status: 503, code: "lab_publish_off" });
    expect(calls).toEqual([]);
  });

  it("waits and alerts once when the repository is missing, writing nothing", async () => {
    const p = await approved();
    const notify = vi.fn(async () => true);
    const { git, calls } = fakeGit({ checkAccess: async () => ({ ok: false, repo: gitLib.DEFAULT_REPO, code: "repo_missing", detail: "Not found" }) });
    const first = await pub.submitPublication(OWNER, EXP, { publicationId: p.id }, { env: ENV, git, notify });
    expect(first).toMatchObject({ status: "waiting", alerted: true, publication: { status: "approved", lastErrorCode: "prerequisite:repo_missing" } });
    const second = await pub.submitPublication(OWNER, EXP, { publicationId: p.id }, { env: ENV, git, notify });
    expect(second.alerted).toBe(false);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => c.op === "push")).toEqual([]);
  });

  it("a rejected push fails without touching the run; the retry reuses the pull request", async () => {
    const p = await approved();
    const before = (await db.select().from(schema.labExperimentRun).where(eq(schema.labExperimentRun.id, runId)))[0]!;
    let fail = true;
    const fake = fakeGit();
    const push = fake.git.push;
    fake.git.push = async (input) => {
      if (fail) {
        fail = false;
        throw new gitLib.PublishError("The branch moved: update rejected.", 409, "push_rejected");
      }
      return push(input);
    };
    const failed = await pub.submitPublication(OWNER, EXP, { publicationId: p.id }, { env: ENV, git: fake.git });
    expect(failed).toMatchObject({ status: "failed", publication: { status: "failed", lastErrorCode: "push_rejected", attempts: 1 } });
    const ok = await pub.submitPublication(OWNER, EXP, { publicationId: p.id }, { env: ENV, git: fake.git });
    expect(ok).toMatchObject({ status: "submitted", publication: { status: "submitted", prNumber: 7, headSha: SHA("a"), attempts: 2 } });
    const pushed = fake.calls.find((c) => c.op === "push")!.arg as { branch: string; dir: string; digest: string; files: unknown[] };
    expect(pushed).toMatchObject({ branch: `lab/${EXP}`, dir: `experiments/${EXP}`, digest: p.bundleDigest });
    // A second submit finds the open PR and opens no other.
    fake.git.findOpenPr = async () => ({ number: 7, url: "u", headSha: SHA("a"), state: "open", merged: false, mergeSha: null });
    await db.update(schema.labPublication).set({ status: "failed" }).where(eq(schema.labPublication.id, p.id));
    await pub.submitPublication(OWNER, EXP, { publicationId: p.id }, { env: ENV, git: fake.git });
    expect(fake.calls.filter((c) => c.op === "open")).toHaveLength(1);
    const after = (await db.select().from(schema.labExperimentRun).where(eq(schema.labExperimentRun.id, runId)))[0]!;
    expect(after).toEqual(before);
  });

  it("records pull request events once each; the merge commit never changes", async () => {
    const p = await approved();
    const { git } = fakeGit();
    await pub.submitPublication(OWNER, EXP, { publicationId: p.id }, { env: ENV, git });
    const ev = { deliveryId: "d-1", prNumber: 7, action: "closed" as const, merged: true, headSha: SHA("a"), mergeSha: SHA("b") };
    const merged = await pub.recordPrEvent(OWNER, EXP, ev);
    expect(merged).toMatchObject({ replay: false, publication: { status: "merged", mergeSha: SHA("b") } });
    expect(await pub.recordPrEvent(OWNER, EXP, ev)).toMatchObject({ replay: true });
    await expect(pub.recordPrEvent(OWNER, EXP, { ...ev, deliveryId: "d-2", mergeSha: SHA("c") })).rejects.toMatchObject({ status: 409 });
    await expect(pub.recordPrEvent(OWNER, EXP, { ...ev, deliveryId: "d-3", prNumber: 99 })).rejects.toMatchObject({ status: 404 });
  });

  it("sync reads the pull request state", async () => {
    const p = await approved();
    const fake = fakeGit();
    await pub.submitPublication(OWNER, EXP, { publicationId: p.id }, { env: ENV, git: fake.git });
    fake.setPr({ number: 7, url: "u", headSha: SHA("a"), state: "closed", merged: true, mergeSha: SHA("d") });
    expect(await pub.syncPublication(OWNER, EXP, { publicationId: p.id }, { env: ENV, git: fake.git })).toMatchObject({ publication: { status: "merged", mergeSha: SHA("d") } });
    expect(await pub.syncPublication(OWNER, EXP, { publicationId: p.id }, { env: ENV, git: fake.git })).toMatchObject({ replay: true });
  });

  it("links an article revision only after the merge", async () => {
    const p = await approved();
    const { git } = fakeGit();
    await pub.submitPublication(OWNER, EXP, { publicationId: p.id }, { env: ENV, git });
    const [post] = await db.insert(schema.post).values({ collection: "blog", slug: "lambda-python-vs-go", title: "Lambda Python vs Go", description: "What we measured when we ran the same handler in Python and Go on AWS Lambda.", body: "## Results", category: "aws", tags: ["aws"], contentType: "tutorial", status: "draft", authorId: "admin" }).returning();
    const [rev] = await db.insert(schema.revision).values({ entity: "post", entityId: post!.id, version: 1, reason: "save", payload: {} }).returning();
    const [other] = await db.insert(schema.revision).values({ entity: "page", entityId: post!.id, version: 1, reason: "save", payload: {} }).returning();
    const link = { publicationId: p.id, postId: post!.id, revisionId: rev!.id };
    await expect(pub.linkArticle(OWNER, EXP, link)).rejects.toMatchObject({ status: 409 });
    await pub.recordPrEvent(OWNER, EXP, { deliveryId: "merge-1", prNumber: 7, action: "closed", merged: true, headSha: SHA("a"), mergeSha: SHA("b") });
    await expect(pub.linkArticle(OWNER, EXP, { ...link, revisionId: other!.id })).rejects.toMatchObject({ status: 409 });
    expect(await pub.linkArticle(OWNER, EXP, link)).toMatchObject({ articlePostId: post!.id, articleRevisionId: rev!.id, linkedBy: "owner@example.com" });
  });

  it("route: admin only; prepare, approve, submit and the file list", async () => {
    const req = (p: string, method = "GET", body?: unknown) =>
      new Request(`https://jithendar.com${p}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const params = { params: Promise.resolve({ id: EXP }) };
    const base = `/api/admin/lab/experiments/${EXP}/publication`;
    vi.stubEnv("LAB_PUBLISH", "off");
    const made = await route.POST(req(base, "POST", { action: "prepare", runId, summaryId }), params);
    expect(made.status).toBe(200);
    const id = ((await made.json()) as { publication: { id: string; bundleDigest: string } }).publication;
    expect((await route.POST(req(base, "POST", { action: "approve", publicationId: id.id, digest: id.bundleDigest }), params)).status).toBe(200);
    expect((await route.POST(req(base, "POST", { action: "submit", publicationId: id.id }), params)).status).toBe(503);
    expect((await route.POST(req(base, "POST", { action: "nope" }), params)).status).toBe(400);
    const view = (await (await route.GET(req(base), params)).json()) as { publications: Record<string, unknown>[]; paused: boolean };
    expect(view.paused).toBe(true);
    expect(view.publications[0]).not.toHaveProperty("files");
    const files = (await (await route.GET(req(`${base}?publication=${id.id}`), params)).json()) as { files: unknown[] };
    expect(files.files.length).toBeGreaterThan(5);
    vi.unstubAllEnvs();
    currentUser = { ...ADMIN, role: "author" };
    expect((await route.GET(req(base), params)).status).toBe(403);
  });

  it("migration 0131: idempotent; rollback refuses while publications exist", async () => {
    const statements = (file: string) => readFileSync(file, "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean);
    const exec = async (file: string) => {
      for (const s of statements(file)) await db.execute(sql.raw(s));
    };
    const UP = path.resolve(migrationsDir(), "0131_lab_publication.sql");
    const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0131_lab_publication.down.sql");
    expect(existsSync(DOWN)).toBe(true);
    const hasTable = async (n: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${n}`)).length > 0;
    await exec(UP);
    await exec(DOWN);
    expect(await hasTable("lab_publication")).toBe(false);
    expect(await hasTable("lab_media_asset")).toBe(true);
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0131_lab_publication.sql'`))).toHaveLength(0);
    await exec(UP);
    await ready();
    await expect(exec(DOWN)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/export them before dropping/) } });
    expect(await hasTable("lab_publication")).toBe(true);
  });

  it("the Lab Manager's media callback records a capture with the same checks and needs the token", async () => {
    const TOKEN = "t".repeat(40);
    const env = { SEO_AGENT_CALLBACK_TOKEN: TOKEN };
    const body = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("pixels")]);
    const url = `/internal/seo-agent/lab/experiments/${EXP}/media`;
    const capture = { action: "capture", runId, kind: "screenshot", capturedAt: new Date(Date.now() + 1000).toISOString(), display: { kind: "job-xvfb", number: 90, session: "lab-job" }, recipe: { id: "gui-smoke", version: "1", step: "page.png" }, artifact: { name: "page.png", sha256: safety.sha256(body) }, contentBase64: body.toString("base64"), textLayer: "Home" };
    expect((await handleCallback("POST", url, "Bearer wrong", capture, env)).status).toBe(401);
    const bad = await handleCallback("POST", url, `Bearer ${TOKEN}`, { ...capture, kind: "chart" }, env);
    expect(bad.status).toBe(400);
    const ok = await handleCallback("POST", url, `Bearer ${TOKEN}`, capture, env);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ blocked: false, asset: { kind: "screenshot", status: "pending_review", createdBy: "Lab Manager (seo-agent)" } });
    const other = Buffer.concat([body, Buffer.from("desktop")]);
    const personal = await handleCallback("POST", url, `Bearer ${TOKEN}`, { ...capture, display: { kind: "job-xvfb", number: 10, session: "xrdp" }, artifact: { name: "desktop.png", sha256: safety.sha256(other) }, contentBase64: other.toString("base64") }, env);
    expect(personal.status).toBe(200);
    expect(personal.body).toMatchObject({ blocked: true, asset: { status: "quarantined", hasBody: false } });
  });
});
