import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { freshDb } from "./db-helpers";
import type { SessionUser } from "@/lib/session";

/**
 * KAN-212 (D-417): generating the experiment source. From an approved specification the generator writes the Python
 * and Go handlers, the Terraform module and per-cell roots, the harness and the fixtures. Both handlers are built from a
 * clean checkout and compared on identical normal and error fixtures; invalid Terraform, unexpected providers and
 * secrets are rejected; regenerating from pinned inputs gives the same source digest. No cloud resource is created.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const { compileSpec } = await import("@/lib/lab-experiments/spec");
const { generateSource, expectedOutput, payloadEvent, cellsFor } = await import("@/lib/lab-experiments/generator/generate");
const { validateSource, writeTree, scanHcl } = await import("@/lib/lab-experiments/generator/validate");
const { runGenerateStage } = await import("@/lib/lab-experiments/generator/stage");
const { PINS, GENERATOR_VERSION } = await import("@/lib/lab-experiments/generator/templates");
const planner = await import("@/lib/lab-experiments/planner");
const generateRoute = await import("@/app/api/admin/lab/experiments/[id]/generate/route");
const sourceRoute = await import("@/app/api/admin/lab/experiments/[id]/source/route");
type ExperimentSpec = import("@/lib/lab-experiments/spec").ExperimentSpec;
type SourceFile = import("@/lib/lab-experiments/generator/generate").SourceFile;

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const WHO = { id: "admin", label: "admin@example.com" };
const NOW = new Date("2026-12-17T06:00:00Z");
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const req = (url: string, method = "GET", body?: unknown) =>
  new Request(`https://jithendar.com${url}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

function specFor(over: Record<string, unknown> = {}): ExperimentSpec {
  const r = compileSpec({ recipeId: "aws-lambda-python-vs-go", experimentId: "lambda-py-go-1", teardownOwner: "Jithendar", accountId: ACCOUNT, ...over }, NOW);
  if (!r.ok) throw new Error(r.problems.join("; "));
  return r.spec;
}
const fileOf = (files: SourceFile[], p: string) => {
  const f = files.find((x) => x.path === p);
  if (!f) throw new Error(`missing ${p}`);
  return f.content;
};
const has = (bin: string) => spawnSync("sh", ["-c", `command -v ${bin}`]).status === 0;
const tmp = () => mkdtempSync(path.join(tmpdir(), "kan212-"));
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
const replace = (files: SourceFile[], p: string, content: string) => files.map((f) => (f.path === p ? { ...f, content } : f));
const codes = (v: { findings: { code: string }[] }) => v.findings.map((f) => f.code);

describe("generated source", () => {
  it("is deterministic from pinned inputs and changes when the specification changes", () => {
    const a = generateSource(specFor());
    const b = generateSource(specFor());
    expect(a.manifest.sourceDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(b.manifest).toEqual(a.manifest);
    expect(b.files).toEqual(a.files);
    expect(a.manifest.generator).toBe(GENERATOR_VERSION);
    expect(a.manifest.pins).toEqual(PINS);
    const other = generateSource(specFor({ experimentId: "lambda-py-go-2" }));
    expect(other.manifest.sourceDigest).not.toBe(a.manifest.sourceDigest);
    // Files are listed in a stable order and every one is hashed in the manifest.
    expect(a.files.map((f) => f.path)).toEqual([...a.files.map((f) => f.path)].sort());
    expect(a.manifest.files.map((f) => f.path)).toEqual(a.files.map((f) => f.path));
  });

  it("generates one root per allowed memory size and excludes sizes the infra policy refuses, with the reason", () => {
    const spec = specFor();
    const { allowed, excluded } = cellsFor(spec);
    expect(allowed).toEqual([128, 256, 512]);
    expect(excluded).toEqual([expect.objectContaining({ memoryMb: 1024, reason: expect.stringContaining("512") })]);
    const { files, manifest } = generateSource(spec);
    for (const m of allowed) expect(files.some((f) => f.path === `terraform/cells/${m}/main.tf`)).toBe(true);
    expect(files.some((f) => f.path.startsWith("terraform/cells/1024/"))).toBe(false);
    expect(manifest.excluded).toEqual(excluded);
    expect(fileOf(files, "README.md")).toContain("1024");
  });

  it("pins Terraform and the provider exactly, uses the boundary from the specification and keeps no state backend", () => {
    const spec = specFor();
    const { files } = generateSource(spec);
    const versions = fileOf(files, "terraform/modules/lambda-pair/v1/versions.tf");
    expect(versions).toContain(`required_version = "= ${PINS.terraform}"`);
    expect(versions).toContain(`version = "= ${PINS.providers["registry.terraform.io/hashicorp/aws"]}"`);
    const cell = fileOf(files, "terraform/cells/128/main.tf");
    expect(cell).toContain(`permissions_boundary = "${spec.identity.boundary}"`);
    expect(cell).not.toMatch(/backend\s+"/);
    expect(cell).not.toMatch(/\b\d{12}\b/);
    for (const f of files) expect(f.path).not.toMatch(/tfstate|\.zip$|tfvars|\.terraform\//);
  });
});

describe("validation", () => {
  it("accepts the generated source", async () => {
    const v = await validateSource(generateSource(specFor()).files, { tools: false });
    expect(v.findings).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.unrun.map((u) => u.check)).toContain("terraform validate");
  });

  it("rejects invalid Terraform", async () => {
    const { files } = generateSource(specFor());
    const p = "terraform/cells/128/main.tf";
    const broken = replace(files, p, fileOf(files, p).replace(/}\s*$/, ""));
    expect("error" in scanHcl(fileOf(broken, p))).toBe(true);
    const v = await validateSource(broken, { tools: false });
    expect(v.ok).toBe(false);
    expect(codes(v)).toContain("terraform_syntax");
  });

  it("rejects an unexpected provider, an unpinned provider, a provisioner and a remote module", async () => {
    const { files } = generateSource(specFor());
    const p = "terraform/modules/lambda-pair/v1/main.tf";
    const extra = `\nresource "google_storage_bucket" "x" {\n  name = "moks-lab-x"\n}\n`;
    const v1 = await validateSource(replace(files, p, fileOf(files, p) + extra), { tools: false });
    expect(codes(v1)).toContain("unexpected_provider");

    const vp = "terraform/modules/lambda-pair/v1/versions.tf";
    const v2 = await validateSource(replace(files, vp, fileOf(files, vp).replace(/(\n\s+)version(\s*)= "= [^"]+"/, '$1version$2= "~> 6.0"')), { tools: false });
    expect(codes(v2)).toContain("unpinned_provider");

    const prov = fileOf(files, p).replace(/resource "aws_iam_role" "exec" \{/, 'resource "aws_iam_role" "exec" {\n  provisioner "local-exec" {\n    command = "true"\n  }');
    expect(codes(await validateSource(replace(files, p, prov), { tools: false }))).toContain("provisioner");

    const cell = "terraform/cells/128/main.tf";
    const remote = fileOf(files, cell).replace(/source(\s*)= "\.\.\/\.\.\/modules\/lambda-pair\/v1"/, 'source$1= "git::https://example.com/m.git"');
    expect(codes(await validateSource(replace(files, cell, remote), { tools: false }))).toContain("remote_module");
  });

  it("rejects secrets and forbidden files in the generated tree", async () => {
    const { files } = generateSource(specFor());
    const leaked = replace(files, "handlers/python/handler.py", fileOf(files, "handlers/python/handler.py") + `\nKEY = "AKIA${"ABCDEFGHIJKLMNOP"}"\n`);
    expect(codes(await validateSource(leaked, { tools: false }))).toContain("secret");
    const pem = [...files, { path: "notes.txt", content: `-----BEGIN ${"RSA PRIVATE"} KEY-----\nabc\n` }];
    expect(codes(await validateSource(pem, { tools: false }))).toContain("secret");
    for (const bad of ["terraform/cells/128/terraform.tfstate", "dist/python.zip", "terraform/cells/128/prod.tfvars", ".env"]) {
      const v = await validateSource([...files, { path: bad, content: "x" }], { tools: false });
      expect(codes(v), bad).toContain("forbidden_file");
    }
  });

  it("refuses a name longer than AWS allows", async () => {
    const v = await validateSource(generateSource(specFor()).files, { tools: false, maxNameLength: 20 });
    expect(codes(v)).toContain("name_too_long");
  });

  it.runIf(has("gofmt") && has("python3"))("runs gofmt and the Python compile check on the tree", async () => {
    const v = await validateSource(generateSource(specFor()).files);
    expect(v.findings).toEqual([]);
    expect(v.ran).toEqual(expect.arrayContaining(["gofmt", "python compile"]));
  });
});

describe("handlers built from a clean checkout", () => {
  const cases = () => {
    const { files } = generateSource(specFor());
    const fixtures = files.filter((f) => f.path.startsWith("fixtures/payloads/") || f.path.startsWith("fixtures/errors/"));
    return { files, fixtures };
  };

  it("the expected outputs come from the reference implementation for every normal and error fixture", () => {
    const { files, fixtures } = cases();
    expect(fixtures.filter((f) => f.path.startsWith("fixtures/payloads/")).map((f) => path.basename(f.path))).toEqual(["medium-64kib.json", "small-1kib.json"]);
    expect(fixtures.filter((f) => f.path.startsWith("fixtures/errors/")).length).toBeGreaterThanOrEqual(5);
    for (const f of fixtures) {
      const expected = JSON.parse(fileOf(files, f.path.replace(/^fixtures\/(payloads|errors)\//, "fixtures/expected/")));
      expect(expected).toEqual(expectedOutput(JSON.parse(f.content)));
    }
    expect(expectedOutput(payloadEvent("small-1kib"))).toMatchObject({ ok: true, bytes: 1024, rounds: 1000 });
    expect(expectedOutput([1, 2, 3])).toEqual({ ok: false, error: { code: "bad_request", message: "event must be a JSON object" } });
  });

  it.runIf(has("python3"))("the Python handler returns the expected output on every fixture", () => {
    const { files, fixtures } = cases();
    const dir = tmp();
    return writeTree(dir, files).then(() => {
      for (const f of fixtures) {
        const out = execFileSync("python3", ["-I", path.join(dir, "handlers/python/handler.py")], { input: f.content }).toString();
        expect(JSON.parse(out), f.path).toEqual(JSON.parse(fileOf(files, f.path.replace(/^fixtures\/(payloads|errors)\//, "fixtures/expected/"))));
      }
    });
  });

  it.runIf(has("go") && has("python3"))(
    "the Go handler gives the same output as the Python handler on identical fixtures",
    async () => {
      const { files, fixtures } = cases();
      const dir = tmp();
      await writeTree(dir, files);
      const bin = path.join(dir, "host-go");
      execFileSync("go", ["build", "-C", path.join(dir, "handlers/go"), "-trimpath", "-buildvcs=false", "-o", bin, "."], { env: { ...process.env, CGO_ENABLED: "0", GOFLAGS: "-mod=mod", GOTOOLCHAIN: "local" } });
      for (const f of fixtures) {
        const go = execFileSync(bin, [], { input: f.content, env: { ...process.env, MOKS_LAB_EXPERIMENT: "" } }).toString();
        const py = execFileSync("python3", ["-I", path.join(dir, "handlers/python/handler.py")], { input: f.content }).toString();
        expect(JSON.parse(go), f.path).toEqual(JSON.parse(py));
      }
    },
    120_000,
  );

  it.runIf(has("go") && has("zip") && has("python3"))(
    "build.sh produces byte-identical packages from two clean checkouts",
    async () => {
      const { files } = generateSource(specFor());
      const builds = [];
      for (let i = 0; i < 2; i++) {
        const dir = tmp();
        await writeTree(dir, files);
        execFileSync("bash", [path.join(dir, "build.sh")], { cwd: dir, env: { ...process.env, GOTOOLCHAIN: "local" } });
        expect(existsSync(path.join(dir, "dist/python.zip"))).toBe(true);
        expect(existsSync(path.join(dir, "dist/go.zip"))).toBe(true);
        builds.push({ py: sha(path.join(dir, "dist/python.zip")), go: sha(path.join(dir, "dist/go.zip")), manifest: JSON.parse(readFileSync(path.join(dir, "dist/build-manifest.json"), "utf8")) });
      }
      expect(builds[1]!.py).toBe(builds[0]!.py);
      expect(builds[1]!.go).toBe(builds[0]!.go);
      expect(builds[0]!.manifest.packages).toEqual({ "go.zip": builds[0]!.go, "python.zip": builds[0]!.py });
      expect(builds[0]!.manifest.goToolchain).toMatch(/^go\d/);
    },
    240_000,
  );
});

describe("harness", () => {
  it.runIf(has("python3"))("plans a deterministic, interleaved schedule and parses Lambda REPORT lines", async () => {
    const { files } = generateSource(specFor());
    const dir = tmp();
    await writeTree(dir, files);
    const run = (args: string[], input?: string, env: Record<string, string> = {}) => execFileSync("python3", ["-I", path.join(dir, "harness/run.py"), ...args], { input, env: { ...process.env, PATH: process.env.PATH ?? "", ...env } }).toString();
    const a = run(["plan"]);
    expect(run(["plan"])).toBe(a);
    const steps = JSON.parse(a) as { round: number; memoryMb: number; runtime: string; intended: string }[];
    // 3 rounds × 3 memory sizes × 2 payloads × (20 cold + 200 warm) pairs × 2 runtimes.
    expect(steps).toHaveLength(3 * 3 * 2 * 220 * 2);
    expect(new Set(steps.map((s) => s.memoryMb))).toEqual(new Set([128, 256, 512]));
    for (let i = 0; i < steps.length; i += 2) expect(new Set([steps[i]!.runtime, steps[i + 1]!.runtime])).toEqual(new Set(["go", "py"]));
    const report =
      "REPORT RequestId: abc\tDuration: 12.34 ms\tBilled Duration: 13 ms\tMemory Size: 128 MB\tMax Memory Used: 40 MB\tInit Duration: 101.50 ms\t\n" +
      "REPORT RequestId: def\tDuration: 2.00 ms\tBilled Duration: 2 ms\tMemory Size: 128 MB\tMax Memory Used: 41 MB\t\n";
    const parsed = JSON.parse(run(["parse-report"], report));
    expect(parsed).toEqual([
      expect.objectContaining({ requestId: "abc", kind: "cold", durationMs: 12.34, initMs: 101.5 }),
      expect.objectContaining({ requestId: "def", kind: "warm", durationMs: 2 }),
    ]);
    // run refuses outside the experiment's Lab Job, and without --execute it invokes nothing.
    const fns = path.join(dir, "functions.json");
    writeFileSync(fns, JSON.stringify({ "128": { py: "a", go: "b" } }));
    expect(spawnSync("python3", ["-I", path.join(dir, "harness/run.py"), "run", "--functions", fns, "--out", path.join(dir, "r.jsonl")], { env: { ...process.env, MOKS_LAB_EXPERIMENT: "" } }).status).not.toBe(0);
    const dry = JSON.parse(run(["run", "--functions", fns, "--out", path.join(dir, "r.jsonl")], undefined, { MOKS_LAB_EXPERIMENT: "lambda-py-go-1" }));
    expect(dry.steps).toBe(steps.length);
    expect(existsSync(path.join(dir, "r.jsonl"))).toBe(false);
  });
});

describe("generate stage", () => {
  let db: Db;
  let accountId: string;
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
    const [a] = await db
      .insert(schema.labCloudAccount)
      .values({ name: "Sandbox A", provider: "aws", accountRef: "000000000000", regions: ["eu-central-1"], scope: "team-a", trustRef: "arn:aws:iam::000000000000:role/moks-lab-broker", status: "enabled", approvedBy: "admin", approvedAt: NOW, connectionStatus: "ok" })
      .returning();
    accountId = a!.id;
    currentUser = ADMIN;
  });
  afterEach(() => {
    setDbForTests(undefined);
    vi.restoreAllMocks();
  });

  async function queued() {
    const probes = {
      labTarget: async () => ({ state: "ready" as const, detail: "ok" }),
      account: async (id: string) => ({ id, accountRef: "000000000000", status: "enabled", connectionStatus: "ok", regions: ["eu-central-1"], scope: "team-a" }),
      capability: async () => ({ ok: true, detail: "ok" }),
      quota: async (q: { minimum: number }) => ({ value: q.minimum * 10, detail: "ok" }),
      executionRole: async () => ({ ok: true, detail: "ok" }),
      budget: async () => ({ state: "ok" as const, remainingUsd: 50, detail: "ok" }),
    };
    const deps = { db, now: NOW, probes, notify: async () => true, env: {} };
    await planner.createExperiment(WHO, { recipeId: "aws-lambda-python-vs-go", experimentId: "lambda-py-go-1", teardownOwner: "Jithendar", accountId }, deps);
    const probed = await planner.probeExperiment(WHO, "lambda-py-go-1", deps);
    await planner.approveExperiment(WHO, "lambda-py-go-1", probed.experiment.specDigest, deps);
    const r = await planner.resumeExperiment(WHO, "lambda-py-go-1", deps);
    expect(r.experiment.status).toBe("queued");
  }

  it("records a successful attempt and invalidates approvals made for another source digest", async () => {
    await queued();
    await db.insert(schema.labInfraApproval).values({ accountId, region: "eu-central-1", experimentId: "lambda-py-go-1", sourceDigest: "a".repeat(64), planDigest: "b".repeat(64), policyVersion: "lab-infra/v1", status: "approved", authoredBy: "author", approvedBy: "admin", approvedAt: NOW, expiresAt: new Date(NOW.getTime() + 3_600_000) });
    const out = await runGenerateStage(WHO, "lambda-py-go-1", { db, now: NOW, validate: { tools: false } });
    expect(out.status).toBe("succeeded");
    expect(out.invalidatedApprovals).toBe(1);
    const [stage] = await db.select().from(schema.labExperimentStage).where(eq(schema.labExperimentStage.id, out.stageId));
    expect(stage!.status).toBe("succeeded");
    expect((stage!.detail as { attempts: unknown[] }).attempts).toHaveLength(1);
    const [appr] = await db.select().from(schema.labInfraApproval);
    expect(appr!.status).toBe("invalidated");
    expect(appr!.invalidatedReason).toContain(GENERATOR_VERSION);
    // Done once: a second run finds no queued job.
    await expect(runGenerateStage(WHO, "lambda-py-go-1", { db, now: NOW, validate: { tools: false } })).rejects.toMatchObject({ status: 409 });
  });

  it("keeps the failed validation evidence and records the retry as a second attempt", async () => {
    await queued();
    const failed = await runGenerateStage(WHO, "lambda-py-go-1", { db, now: NOW, validate: { tools: false, maxNameLength: 10 } });
    expect(failed.status).toBe("failed");
    expect(codes(failed.attempt.validation)).toContain("name_too_long");
    const ok = await runGenerateStage(WHO, "lambda-py-go-1", { db, now: NOW, validate: { tools: false } });
    expect(ok.status).toBe("succeeded");
    const [stage] = await db.select().from(schema.labExperimentStage).where(eq(schema.labExperimentStage.id, ok.stageId));
    const attempts = (stage!.detail as { attempts: { validation: { ok: boolean } }[] }).attempts;
    expect(attempts.map((a) => a.validation.ok)).toEqual([false, true]);
    const audits = await db.select().from(schema.auditLog);
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["lab.experiment.generate.failed", "lab.experiment.generate.succeeded"]));
  });

  it("refuses an experiment that is not queued", async () => {
    await expect(runGenerateStage(WHO, "nope", { db, now: NOW })).rejects.toMatchObject({ status: 404 });
  });

  it("serves the source and runs the stage through the admin routes", async () => {
    setDbForTests(db);
    await queued();
    const src = await sourceRoute.GET(req("/api/admin/lab/experiments/lambda-py-go-1/source"), { params: Promise.resolve({ id: "lambda-py-go-1" }) });
    expect(src.status).toBe(200);
    const body = (await src.json()) as { manifest: { sourceDigest: string }; files: { path: string }[] };
    expect(body.files.map((f) => f.path)).toContain("manifest.json");
    const gen = await generateRoute.POST(req("/api/admin/lab/experiments/lambda-py-go-1/generate", "POST", {}), { params: Promise.resolve({ id: "lambda-py-go-1" }) });
    expect(gen.status).toBe(200);
    const g = (await gen.json()) as { status: string; attempt: { sourceDigest: string } };
    expect(g.attempt.sourceDigest).toBe(body.manifest.sourceDigest);
    currentUser = { ...ADMIN, role: "author" } as SessionUser;
    const denied = await generateRoute.POST(req("/api/admin/lab/experiments/lambda-py-go-1/generate", "POST", {}), { params: Promise.resolve({ id: "lambda-py-go-1" }) });
    expect([401, 403]).toContain(denied.status);
  });
});
