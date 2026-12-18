import { existsSync, readFileSync } from "node:fs";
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
 * KAN-215 (D-420, migration 0130): screenshots, terminal captures, recordings, charts, clips and GIFs of a Lab
 * experiment. Every secret below is synthetic and every file is a few bytes built here; nothing reaches R2, a cloud,
 * linux-lab or a display.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const safety = await import("@/lib/lab-experiments/media/safety");
const charts = await import("@/lib/lab-experiments/media/charts");
const media = await import("@/lib/lab-experiments/media/service");
const { analyse } = await import("@/lib/lab-experiments/benchmark/analysis");
const bench = await import("@/lib/lab-experiments/benchmark/service");
const { compileSpec } = await import("@/lib/lab-experiments/spec");
const { createAccount, updateAccount } = await import("@/lib/lab-cloud/accounts");
const { submitPlan, approvePlan } = await import("@/lib/lab-cloud/approvals");
const mediaRoute = await import("@/app/api/admin/lab/experiments/[id]/media/route");
const fileRoute = await import("@/app/api/admin/lab/experiments/[id]/media/[assetId]/route");
const brand = await import("@/lib/lab-brand/service");
const brandRoute = await import("@/app/api/admin/lab/brand/route");
const { default: sharp } = await import("sharp");
type RawRecord = import("@/lib/lab-experiments/benchmark/analysis").RawRecord;
type BenchmarkMatrix = import("@/lib/lab-experiments/benchmark/analysis").BenchmarkMatrix;
type BuildInfo = import("@/lib/lab-experiments/benchmark/analysis").BuildInfo;

const DIR = path.resolve("tests/fixtures/lab-bench");
const RAW: RawRecord[] = readFileSync(path.join(DIR, "raw.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const RUN = JSON.parse(readFileSync(path.join(DIR, "run.json"), "utf8")) as { matrix: BenchmarkMatrix; build: BuildInfo };
const clone = () => RAW.map((r) => ({ ...r }));

// Synthetic, shaped like real credentials so the checks see them.
const FAKE_GH = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4";
const FAKE_ANT = "sk-ant-" + "api03-FAKEfakeFAKEfake0123456789";
const FAKE_AWS = "AKIA" + "FAKEFAKEFAKEFAKE";
const PNG = (extra = "pixels") => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(extra)]);
const WEBM = (extra = "frames") => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from(extra)]);
const GIF = (extra = "frames") => Buffer.concat([Buffer.from("GIF89a"), Buffer.from(extra)]);
const JOB = { kind: "job-xvfb", number: 90, session: "lab-job" };

describe("safety checks (KAN-215)", () => {
  it("captures only from the isolated automation display", () => {
    expect(safety.displayFindings("screenshot", JOB)).toEqual([]);
    expect(safety.displayFindings("screenshot", { kind: "headless", session: "lab-job" })).toEqual([]);
    expect(safety.displayFindings("screenshot", null).map((f) => f.code)).toEqual(["no_display"]);
    expect(safety.displayFindings("recording", { kind: "job-xvfb", number: 10, session: "lab-job" }).map((f) => f.code)).toEqual(["personal_session"]); // xrdp
    expect(safety.displayFindings("recording", { kind: "job-xvfb", number: 0, session: "lab-job" }).map((f) => f.code)).toEqual(["personal_session"]); // GNOME
    expect(safety.displayFindings("screenshot", { kind: "job-xvfb", number: 90, session: "gnome" }).map((f) => f.code)).toEqual(["personal_session"]);
    expect(safety.displayFindings("screenshot", { kind: "x11", number: 95, session: "lab-job" }).map((f) => f.code)).toEqual(["personal_session"]);
    expect(safety.displayFindings("terminal", null)).toEqual([]);
    expect(safety.displayFindings("terminal", { kind: "job-xvfb", number: 0, session: "ssh" }).map((f) => f.code)).toEqual(["personal_session"]);
  });

  it("redacts credentials, contact details and home folders, and reports only codes and counts", () => {
    const text = `token=${FAKE_GH}\nkey ${FAKE_ANT} and ${FAKE_AWS}\nmail me at someone@example.com\ncd /home/jithendar/lab && ls /root/\nAuthorization: Bearer abcdefghijklmnop\nok 200`;
    const found = safety.scanText(text);
    expect(found.map((f) => f.code)).toEqual(expect.arrayContaining(["github_token", "anthropic_key", "aws_access_key", "email", "home_folder", "bearer"]));
    expect(JSON.stringify(found)).not.toContain(FAKE_GH);
    const red = safety.redactText(text);
    expect(red.redactions).toBeGreaterThanOrEqual(7);
    for (const s of [FAKE_GH, FAKE_ANT, FAKE_AWS, "someone@example.com", "/home/jithendar", "abcdefghijklmnop"]) expect(red.text).not.toContain(s);
    expect(red.text).toContain("ok 200");
    expect(safety.scanText(red.text)).toEqual([]);
  });

  it("checks type, size and SVG content", () => {
    expect(safety.checkFile("screenshot", PNG(), { textLayer: "Welcome" }).ok).toBe(true);
    expect(safety.checkFile("screenshot", PNG()).findings.map((f) => f.code)).toEqual(["no_text_layer"]);
    expect(safety.checkFile("screenshot", PNG(), { textLayer: `Signed in as someone@example.com` }).findings.map((f) => f.code)).toEqual(["sensitive_email"]);
    expect(safety.checkFile("screenshot", GIF(), { textLayer: "" }).findings.map((f) => f.code)).toEqual(["wrong_type"]);
    expect(safety.checkFile("gif", Buffer.alloc(0)).findings.map((f) => f.code)).toEqual(["empty", "wrong_type"]);
    const big = Buffer.concat([GIF(), Buffer.alloc(safety.MAX_BYTES.gif)]);
    expect(safety.checkFile("gif", big).findings.map((f) => f.code)).toEqual(["oversized"]);
    const bad = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><a href="https://evil.example/">x</a><rect onload="x()"/></svg>`);
    expect(safety.checkFile("chart", bad).findings.map((f) => f.code)).toEqual(expect.arrayContaining(["svg_script", "svg_handler", "svg_external"]));
  });

  it("draws terminal output from redacted text only, bounded to 120 columns and 60 lines", () => {
    const long = Array.from({ length: 80 }, (_, i) => `line ${i} ${"x".repeat(200)}`).join("\n");
    const svg = safety.renderTerminal(long, "recipe · step");
    expect(safety.sniff(Buffer.from(svg))).toBe("image/svg+xml");
    expect(safety.svgFindings(svg)).toEqual([]);
    expect(svg).toContain("line 59");
    expect(svg).not.toContain("line 60 ");
    expect(svg).not.toContain("x".repeat(121));
  });
});

describe("charts from the benchmark fixture (KAN-215)", () => {
  const summary = analyse({ matrix: RUN.matrix, build: RUN.build, records: clone() });
  const req = { summaryId: "00000000-0000-4000-8000-000000000000", metric: "billedMs" as const, statistic: "p50" as const, start: "warm" as const };

  it("plots the summary's values, which match an independent recomputation from the raw records", () => {
    const d = charts.chartData(summary, req);
    expect(d.unit).toBe("ms");
    expect(d.points).toHaveLength(2 * 2 * 2);
    for (const p of d.points) expect(p.value).not.toBeNull();
    expect(charts.verifyAgainstRaw(d, RAW)).toEqual([]);
    const cold = charts.chartData(summary, { ...req, metric: "initMs", start: "cold" });
    expect(charts.verifyAgainstRaw(cold, RAW)).toEqual([]);
    expect(charts.verifyAgainstRaw(charts.chartData(summary, { ...req, statistic: "mean" }), RAW)).toEqual([]);
  });

  it("finds a value that does not match the raw metrics", () => {
    const d = charts.chartData(summary, req);
    const tampered = { ...d, points: d.points.map((p, i) => (i === 0 ? { ...p, value: (p.value ?? 0) + 5 } : p)) };
    expect(charts.verifyAgainstRaw(tampered, RAW)).toHaveLength(1);
    const dropped = RAW.findIndex((r) => r.status === "ok" && (r.initMs === undefined || r.initMs === null));
    expect(charts.verifyAgainstRaw(d, RAW.filter((_, i) => i !== dropped))).toHaveLength(1); // one sample fewer
  });

  it("is deterministic, labelled with units and sample counts, and safe to store", () => {
    const d = charts.chartData(summary, req);
    const cap = charts.caption(d, { runId: "run-1", summaryId: req.summaryId, analysisVersion: summary.analysisVersion });
    const a = charts.renderChart(d, cap);
    expect(charts.renderChart(d, cap)).toBe(a);
    expect(a).toMatch(/<title id="t">Warm-start billed duration/);
    expect(a).toMatch(/ms/);
    expect(a).toMatch(/n=\d+/);
    expect(safety.checkFile("chart", Buffer.from(a)).findings).toEqual([]);
    const alt = charts.altText(d);
    expect(alt).toMatch(/ms/);
    expect(cap).toContain(summary.analysisVersion);
    expect(charts.chartInput.safeParse({ ...req, metric: "initMs" }).success).toBe(false);
  });
});

describe("storage, review and routes (KAN-215)", () => {
  const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
  const OWNER = { id: "owner", label: "owner@example.com" };
  const LAB = { id: null, label: "lab:system" };
  const EXP = "lambda-py-go-1";
  const SRC = RUN.build.sourceDigest;
  const PLAN = JSON.parse(readFileSync(path.resolve("tests/fixtures/lab-infra/minimal-lambda.json"), "utf8").replaceAll("exp-lambda-1", EXP).replaceAll("2026-12-17T20:00:00Z", new Date(Date.now() + 6 * 3600_000).toISOString()) /* the fixture's fixed moks:expires-at must stay within the next 24 hours */) as Record<string, unknown>;
  let db: Db;
  let runId: string;
  let rawId: string;
  let summaryId: string;
  const stored = new Map<string, Buffer>();
  const storage = {
    put: vi.fn(async (key: string, body: Buffer) => void stored.set(key, body)),
    del: vi.fn(async (key: string) => void stored.delete(key)),
  };
  const deps = { storage, env: {} as Record<string, string | undefined> };
  const later = () => new Date(Date.now() + 1000).toISOString();
  const capture = (kind: "screenshot" | "terminal" | "recording", over: Record<string, unknown> = {}) => {
    const body = kind === "recording" ? WEBM() : PNG();
    return { runId, kind, capturedAt: later(), display: JOB, recipe: { id: "gui-smoke", version: "1", step: "open-home" }, artifact: { name: `${kind}.bin`, sha256: safety.sha256(body) }, contentBase64: body.toString("base64"), ...(kind === "screenshot" ? { textLayer: "Home page" } : {}), ...over };
  };

  beforeEach(async () => {
    db = await freshDb();
    stored.clear();
    storage.put.mockClear();
    storage.del.mockClear();
    await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
    currentUser = ADMIN;
    const a = await createAccount(OWNER, { name: "Sandbox A", provider: "aws", accountRef: SANDBOX, regions: ["eu-central-1"], scope: "team-a", trustRef: `arn:aws:iam::${SANDBOX}:role/moks-lab-broker` });
    const accountId = (await updateAccount(OWNER, a.id, { action: "enable" }, REGISTRY)).id;
    const compiled = compileSpec({ recipeId: "aws-lambda-python-vs-go", experimentId: EXP, teardownOwner: "Jithendar", accountId }, new Date());
    if (!compiled.ok) throw new Error(compiled.problems.join("; "));
    await db.insert(schema.labExperiment).values({ experimentId: EXP, title: "Lambda Python vs Go", recipeId: "aws-lambda-python-vs-go", recipeVersion: 1, accountId, region: "eu-central-1", spec: compiled.spec as unknown as Record<string, unknown>, specDigest: compiled.digest, status: "queued", approvedDigest: compiled.digest, approvedBy: "owner@example.com", approvedAt: new Date(), queuedAt: new Date(), teardownOwner: "Jithendar", deadline: new Date(compiled.spec.deadline) });
    const { approval } = await submitPlan(LAB, { accountId, region: "eu-central-1", experimentId: EXP, sourceDigest: SRC, plan: PLAN }, { registry: REGISTRY });
    await approvePlan(OWNER, approval.id, 60, { registry: REGISTRY });
    const now = new Date();
    const [r] = await db
      .insert(schema.labExperimentRun)
      .values({ experimentId: EXP, accountId, approvalId: approval.id, region: "eu-central-1", sourceDigest: SRC, stateBucket: `moks-lab-tfstate-${SANDBOX}`, stateKey: `experiments/${EXP}/terraform.tfstate`, leaseOwner: "w", leaseExpiresAt: now, phase: "completed", outcome: "succeeded", workloadStartedAt: now, verifiedAt: now, startedAt: new Date(now.getTime() - 60_000) })
      .returning();
    runId = r!.id;
    rawId = (await bench.recordRaw(LAB, EXP, { runId, records: clone(), build: RUN.build })).raw.id;
    summaryId = (await bench.analyseRaw(OWNER, EXP, { rawId })).summary.id;
  });
  afterEach(() => {
    setDbForTests(undefined);
  });
  const chartReq = () => ({ summaryId, metric: "billedMs" as const, statistic: "p50" as const, start: "warm" as const });
  const row = async (id: string) => (await db.select().from(schema.labMediaAsset).where(eq(schema.labMediaAsset.id, id)))[0]!;

  it("draws a chart only from a valid summary whose values match the raw records", async () => {
    const out = await media.renderSummaryChart(OWNER, EXP, chartReq(), deps);
    expect(out.asset).toMatchObject({ kind: "chart", origin: "rendered", status: "pending_review", contentType: "image/svg+xml", hasBody: true, runId });
    expect(out.asset.source).toMatchObject({ raw: rawId, summary: summaryId, verifiedAgainstRaw: true });
    expect(out.asset.altText).toMatch(/ms/);
    expect(out.asset.caption).toBeTruthy();
    expect(out.asset.retentionDays).toBe(730);
    expect(await media.renderSummaryChart(OWNER, EXP, chartReq(), deps)).toMatchObject({ replay: true, asset: { id: out.asset.id } });

    // A summary changed after analysis no longer matches the immutable raw records.
    const [s] = await db.select().from(schema.labBenchmarkSummary).where(eq(schema.labBenchmarkSummary.id, summaryId));
    const changed = structuredClone(s!.summary) as { cells: { start: string; billedMs: { p50: number | null } }[] };
    for (const c of changed.cells) if (c.start === "warm" && c.billedMs.p50 !== null) c.billedMs.p50 += 7;
    await db.update(schema.labBenchmarkSummary).set({ summary: changed as unknown as Record<string, unknown> }).where(eq(schema.labBenchmarkSummary.id, summaryId));
    await expect(media.renderSummaryChart(OWNER, EXP, { ...chartReq(), statistic: "mean" }, deps)).resolves.toBeTruthy(); // means untouched
    await expect(media.renderSummaryChart(OWNER, EXP, { ...chartReq(), payload: "small-1kib" }, deps)).rejects.toMatchObject({ status: 409, code: "lab_media_chart_mismatch" });

    await bench.invalidateSummary(OWNER, EXP, { summaryId, reason: "Price list wrong" });
    await expect(media.renderSummaryChart(OWNER, EXP, { ...chartReq(), statistic: "p95" }, deps)).rejects.toMatchObject({ status: 409 });
  });

  it("approves to R2 only after a recheck; quarantine removes the R2 copy and keeps the source data", async () => {
    const { asset } = await media.renderSummaryChart(OWNER, EXP, chartReq(), deps);
    expect(storage.put).not.toHaveBeenCalled();
    const approved = await media.approveAsset(OWNER, EXP, { assetId: asset.id }, deps);
    // Only MOKS-Labs branded copies are published; the SVG master stays private in the database (D-430).
    expect(approved).toMatchObject({ status: "approved", approvedBy: "owner@example.com" });
    expect(approved.r2Key).toMatch(new RegExp(`^jithendar/www/media/lab/${EXP}/${asset.id}/article-[0-9a-f]{16}\\.png$`));
    const master = (await row(asset.id)).body!;
    expect([...stored.keys()].sort().map((k) => k.split("/").pop()!.split("-")[0])).toEqual(["article", "download", "preview", "thumbnail"]);
    for (const b of stored.values()) expect(b.equals(master)).toBe(false);
    await expect(media.approveAsset(OWNER, EXP, { assetId: asset.id }, deps)).rejects.toMatchObject({ status: 409 });

    const q = await media.quarantineAsset(OWNER, EXP, { assetId: asset.id, reason: "Caption names the wrong run" }, deps);
    expect(q).toMatchObject({ status: "quarantined", r2Key: null, hasBody: true, quarantineReason: "Caption names the wrong run" });
    expect(storage.del).toHaveBeenCalledWith(approved.r2Key);
    expect(stored.size).toBe(0);
    const kept = await row(asset.id);
    expect(kept.body).not.toBeNull();
    expect(kept.chartInput).toMatchObject({ request: chartReq() });
    const audits = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action like 'lab.media.%'`)).map((r) => r.action);
    expect(audits).toEqual(expect.arrayContaining(["lab.media.chart.rendered", "lab.media.approved", "lab.media.quarantined"]));
  });

  it("regenerates a chart from the regenerated summary and retires the old one", async () => {
    const { asset } = await media.renderSummaryChart(OWNER, EXP, chartReq(), deps);
    await media.approveAsset(OWNER, EXP, { assetId: asset.id }, deps);
    await expect(media.approveAsset(OWNER, EXP, { assetId: asset.id }, deps)).rejects.toBeTruthy();
    await bench.invalidateSummary(OWNER, EXP, { summaryId, reason: "Analysis rollback drill" });
    await expect(media.regenerateChart(OWNER, EXP, { assetId: asset.id, reason: "summary changed" }, deps)).rejects.toMatchObject({ status: 409 });
    const next = await bench.regenerate(OWNER, EXP, { rawId, reason: "Analysis rollback drill" });
    const out = await media.regenerateChart(OWNER, EXP, { assetId: asset.id, reason: "summary changed" }, deps);
    expect(out.asset.id).not.toBe(asset.id);
    expect(out.asset.source).toMatchObject({ summary: next.summary.id, verifiedAgainstRaw: true });
    expect(await row(asset.id)).toMatchObject({ status: "retired", r2Key: null });
    expect(stored.size).toBe(0);
  });

  it("redacts terminal captures and blocks unsafe screenshots without keeping their bytes", async () => {
    const text = `$ deploy\nexport GH=${FAKE_GH}\nhello from /home/jithendar/lab\ndone`;
    const term = await media.registerCapture(LAB, EXP, { ...capture("terminal"), contentBase64: undefined, text, artifact: { name: "step.log", sha256: safety.sha256(text) } }, deps);
    expect(term).toMatchObject({ blocked: false, asset: { status: "pending_review", redactions: 2, contentType: "image/svg+xml" } });
    const svg = (await row(term.asset.id)).body!.toString("utf8");
    expect(svg).not.toContain(FAKE_GH);
    expect(svg).not.toContain("/home/jithendar");
    expect(svg).toContain("[redacted]");
    await expect(media.registerCapture(LAB, EXP, { ...capture("terminal"), contentBase64: undefined, text: text + "!", artifact: { name: "step.log", sha256: safety.sha256(text) } }, deps)).rejects.toMatchObject({ status: 409 });

    const shot = await media.registerCapture(LAB, EXP, capture("screenshot", { textLayer: `API key: ${FAKE_ANT}` }), deps);
    expect(shot.blocked).toBe(true);
    expect(shot.findings.map((f) => f.code)).toContain("sensitive_anthropic_key");
    expect(shot.asset).toMatchObject({ status: "quarantined", hasBody: false, retentionDays: 30 });
    expect((await row(shot.asset.id)).body).toBeNull();
    expect(JSON.stringify(shot.asset)).not.toContain(FAKE_ANT);

    const noText = await media.registerCapture(LAB, EXP, capture("screenshot", { textLayer: null, contentBase64: PNG("b").toString("base64"), artifact: { name: "b.png", sha256: safety.sha256(PNG("b")) } }), deps);
    expect(noText.findings.map((f) => f.code)).toEqual(["no_text_layer"]);
  });

  it("refuses captures from a personal session or no display, and the wrong file", async () => {
    const xrdp = await media.registerCapture(LAB, EXP, capture("recording", { display: { kind: "job-xvfb", number: 10, session: "lab-job" } }), deps);
    expect(xrdp).toMatchObject({ blocked: true, asset: { status: "quarantined", hasBody: false } });
    const none = await media.registerCapture(LAB, EXP, capture("screenshot", { display: null, contentBase64: PNG("c").toString("base64"), artifact: { name: "c.png", sha256: safety.sha256(PNG("c")) } }), deps);
    expect(none.findings.map((f) => f.code)).toEqual(["no_display"]);
    const wrong = GIF("x");
    const typed = await media.registerCapture(LAB, EXP, capture("screenshot", { contentBase64: wrong.toString("base64"), artifact: { name: "x.png", sha256: safety.sha256(wrong) } }), deps);
    expect(typed.findings.map((f) => f.code)).toEqual(["wrong_type"]);
    await expect(media.registerCapture(LAB, EXP, capture("screenshot", { artifact: { name: "x.png", sha256: "0".repeat(64) } }), deps)).rejects.toMatchObject({ status: 409 });
    await expect(media.registerCapture(LAB, EXP, capture("screenshot", { capturedAt: new Date(Date.now() - 3_600_000).toISOString() }), deps)).rejects.toMatchObject({ status: 409 });
    const ok = await media.registerCapture(LAB, EXP, capture("screenshot"), deps);
    expect(ok).toMatchObject({ blocked: false, replay: false, asset: { status: "pending_review", origin: "captured" } });
    expect(await media.registerCapture(LAB, EXP, capture("screenshot"), deps)).toMatchObject({ replay: true, asset: { id: ok.asset.id } });
  });

  it("a failed GIF changes nothing else; a rendered GIF waits for review", async () => {
    const rec = await media.registerCapture(LAB, EXP, capture("recording"), deps);
    const job = { tool: "ffmpeg", argvSha256: "a".repeat(64), limits: { seconds: 10, fps: 10, width: 800 } };
    const failed = await media.registerRender(LAB, EXP, { runId, kind: "gif", sourceAssetId: rec.asset.id, renderedAt: later(), job, result: { status: "failed", reason: "FFmpeg is not available" } }, deps);
    expect(failed.asset).toMatchObject({ status: "failed", failure: "FFmpeg is not available", hasBody: false, sha256: null });
    expect(await row(rec.asset.id)).toMatchObject({ status: "pending_review", sha256: rec.asset.sha256 });
    expect((await row(rec.asset.id)).body).not.toBeNull();
    const raws = rowsOf<{ n: number }>(await db.execute(sql`select record_count as n from lab_benchmark_raw where id = ${rawId}`));
    expect(Number(raws[0]!.n)).toBe(RAW.length);
    const gif = await media.registerRender(LAB, EXP, { runId, kind: "gif", sourceAssetId: rec.asset.id, renderedAt: later(), job, result: { status: "ok", contentBase64: GIF().toString("base64") } }, deps);
    expect(gif.asset).toMatchObject({ status: "pending_review", origin: "rendered", kind: "gif", contentType: "image/gif" });
    await media.quarantineAsset(OWNER, EXP, { assetId: rec.asset.id, reason: "Shows a private tab" }, deps);
    await expect(media.registerRender(LAB, EXP, { runId, kind: "clip", sourceAssetId: rec.asset.id, renderedAt: later(), job, result: { status: "ok", contentBase64: WEBM("y").toString("base64") } }, deps)).rejects.toMatchObject({ status: 409 });
  });

  it("switches off with LAB_MEDIA=off or per kind, and expires bytes after retention", async () => {
    await expect(media.renderSummaryChart(OWNER, EXP, chartReq(), { ...deps, env: { LAB_MEDIA: "off" } })).rejects.toMatchObject({ status: 503, code: "lab_media_off" });
    await expect(media.registerCapture(LAB, EXP, capture("screenshot"), { ...deps, env: { LAB_MEDIA_KINDS: "chart,terminal" } })).rejects.toMatchObject({ status: 503, code: "lab_media_kind_off" });
    expect((await media.mediaView(EXP)).assets).toEqual([]);
    const { asset } = await media.renderSummaryChart(OWNER, EXP, chartReq(), deps);
    await media.approveAsset(OWNER, EXP, { assetId: asset.id }, deps);
    expect(await media.expireMedia({ ...deps, now: new Date(Date.now() + 731 * 86_400_000) })).toBe(1);
    expect(await row(asset.id)).toMatchObject({ body: null, r2Key: null });
    expect(stored.size).toBe(0);
  });

  it("routes: admin only; list without bytes, chart, and the file with safe headers", async () => {
    const req = (p: string, method = "GET", body?: unknown) =>
      new Request(`https://jithendar.com${p}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const params = { params: Promise.resolve({ id: EXP }) };
    const base = `/api/admin/lab/experiments/${EXP}/media`;
    const made = await mediaRoute.POST(req(base, "POST", { action: "chart", ...chartReq() }), params);
    expect(made.status).toBe(200);
    const id = ((await made.json()) as { asset: { id: string } }).asset.id;
    expect((await mediaRoute.POST(req(base, "POST", { action: "chart", ...chartReq(), metric: "nope" }), params)).status).toBe(400);
    const list = (await (await mediaRoute.GET(req(base), params)).json()) as { assets: Record<string, unknown>[] };
    expect(list.assets).toHaveLength(1);
    expect(list.assets[0]).not.toHaveProperty("body");
    const file = await fileRoute.GET(req(`${base}/${id}`), { params: Promise.resolve({ id: EXP, assetId: id }) });
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("image/svg+xml");
    expect(file.headers.get("x-content-type-options")).toBe("nosniff");
    expect(file.headers.get("content-security-policy")).toMatch(/sandbox/);
    expect((await file.text()).startsWith("<svg")).toBe(true);
    currentUser = { ...ADMIN, role: "author" };
    expect((await mediaRoute.GET(req(base), params)).status).toBe(403);
    expect((await mediaRoute.POST(req(base, "POST", { action: "chart", ...chartReq() }), params)).status).toBe(403);
    expect((await fileRoute.GET(req(`${base}/${id}`), { params: Promise.resolve({ id: EXP, assetId: id }) })).status).toBe(403);
  });

  const realShot = async (seed: number) => {
    const png = await sharp({ create: { width: 640, height: 400, channels: 3, background: { r: 20 + seed, g: 24, b: 30 } } }).png().toBuffer();
    return capture("screenshot", { contentBase64: png.toString("base64"), artifact: { name: `shot-${seed}.png`, sha256: safety.sha256(png) }, textLayer: "Lab home" });
  };
  const derivs = async (assetId: string) => db.select().from(schema.labMediaDerivative).where(eq(schema.labMediaDerivative.assetId, assetId));

  it("watermarks on approval: branded copies public, master private, every variant checked (D-430)", async () => {
    const shot = await media.registerCapture(LAB, EXP, await realShot(1), deps);
    const approved = await media.approveAsset(OWNER, EXP, { assetId: shot.asset.id, altText: "The Lab home page after deploy", caption: "Home page served by the Lambda" }, deps);
    const master = (await row(shot.asset.id)).body!;
    const rows = await derivs(shot.asset.id);
    expect(rows.map((r) => r.variant).sort()).toEqual(["article", "download", "export", "preview", "thumbnail"]);
    for (const r of rows) {
      expect(r).toMatchObject({ masterSha256: shot.asset.sha256, brandVersion: 0, tone: "dark" });
      expect(r.sha256).not.toBe(shot.asset.sha256);
      expect((r.verification as { ok: boolean }).ok).toBe(true);
      expect(r.status).toBe(r.variant === "export" ? "ready" : "published");
    }
    expect(stored.size).toBe(4);
    for (const [k, b] of stored) {
      expect(b.equals(master)).toBe(false);
      expect(k).not.toContain("export");
    }
    expect(approved.r2Key).toBe(rows.find((r) => r.variant === "article")!.r2Key);
    // The master is unchanged, and a branded copy is never taken as a new original.
    expect(safety.sha256(master)).toBe(shot.asset.sha256);
    const article = rows.find((r) => r.variant === "article")!.body!;
    await expect(media.registerCapture(LAB, EXP, capture("screenshot", { contentBase64: article.toString("base64"), artifact: { name: "again.png", sha256: safety.sha256(article) }, textLayer: "x" }), deps)).rejects.toMatchObject({ status: 409 });
  });

  it("rebrands from the master: same settings replay, new settings publish new copies and retire the old", async () => {
    const shot = await media.registerCapture(LAB, EXP, await realShot(2), deps);
    await media.approveAsset(OWNER, EXP, { assetId: shot.asset.id, altText: "The Lab home page after deploy", caption: "Home page served by the Lambda" }, deps);
    const first = (await derivs(shot.asset.id)).filter((r) => r.status === "published");
    const replay = await media.rebrandAsset(OWNER, EXP, { assetId: shot.asset.id, reason: "check again" }, deps);
    expect(replay.outcome.replay).toBe(true);
    expect(replay.outcome.published.map((d) => d.sha256).sort()).toEqual(first.map((r) => r.sha256).sort());

    const saved = await brand.saveBrand(OWNER, { settings: { ...brand.DEFAULT_BRAND_INPUT, position: "top-left", attribution: { enabled: true, text: "jithendar.com" } } });
    expect(saved.version).toBe(1);
    expect(await brand.saveBrand(OWNER, { settings: { ...brand.DEFAULT_BRAND_INPUT, position: "top-left", attribution: { enabled: true, text: "jithendar.com" } } })).toMatchObject({ version: 1 });
    const next = await media.rebrandAsset(OWNER, EXP, { assetId: shot.asset.id, reason: "new branding" }, deps);
    expect(next.outcome.replay).toBe(false);
    expect(next.outcome.brand.version).toBe(1);
    const all = await derivs(shot.asset.id);
    for (const old of first) {
      expect(all.find((r) => r.id === old.id)).toMatchObject({ status: "retired", r2Key: null, body: null });
      expect(stored.has(old.r2Key!)).toBe(false);
    }
    expect(stored.size).toBe(4);
    expect(next.asset.r2Key).toBe(next.outcome.published.find((d) => d.variant === "article")!.r2Key);

    const back = await brand.rollbackBrand(OWNER, { version: 0 + 1, note: "same again" });
    expect(back).toMatchObject({ version: 2 });
    const history = await brand.brandHistory();
    expect(history.versions.map((v) => [v.version, v.active])).toEqual([[2, true], [1, false]]);
  });

  it("quarantine and expiry remove every branded copy; paused branding and clips publish nothing", async () => {
    const shot = await media.registerCapture(LAB, EXP, await realShot(3), deps);
    await media.approveAsset(OWNER, EXP, { assetId: shot.asset.id, altText: "The Lab home page after deploy", caption: "Home page served by the Lambda" }, deps);
    expect(stored.size).toBe(4);
    await media.quarantineAsset(OWNER, EXP, { assetId: shot.asset.id, reason: "Shows a private tab" }, deps);
    expect(stored.size).toBe(0);
    expect((await derivs(shot.asset.id)).every((r) => r.status === "retired" && r.body === null)).toBe(true);
    expect((await row(shot.asset.id)).body).not.toBeNull();

    await brand.saveBrand(OWNER, { settings: { ...brand.DEFAULT_BRAND_INPUT, enabled: false } });
    const other = await media.registerCapture(LAB, EXP, await realShot(4), deps);
    await expect(media.approveAsset(OWNER, EXP, { assetId: other.asset.id, altText: "The Lab home page after deploy", caption: "Home page served by the Lambda" }, deps)).rejects.toMatchObject({ status: 409 });
    expect(await row(other.asset.id)).toMatchObject({ status: "pending_review", r2Key: null });
    expect(stored.size).toBe(0);

    const rec = await media.registerCapture(LAB, EXP, capture("recording"), deps);
    await brand.saveBrand(OWNER, { settings: brand.DEFAULT_BRAND_INPUT });
    await expect(media.approveAsset(OWNER, EXP, { assetId: rec.asset.id, altText: "Recording of the deploy run", caption: "The deploy, start to finish" }, deps)).rejects.toMatchObject({ status: 409 });
    expect(await row(rec.asset.id)).toMatchObject({ status: "pending_review", r2Key: null });
    expect(stored.size).toBe(0);
  });

  it("brands clips and recordings through the Lab Manager's FFmpeg pass, then publishes only the branded copies (D-432)", async () => {
    const { labMotionBrandCallback } = await import("@/lib/lab-brand/motion-callback");
    const rec = await media.registerCapture(LAB, EXP, capture("recording"), deps);
    const master = { width: 1920, height: 1080 };
    const poster = await sharp({ create: { width: 1920, height: 1080, channels: 3, background: { r: 12, g: 12, b: 16 } } }).png().toBuffer();
    expect(await labMotionBrandCallback({ action: "pending" })).toMatchObject({ pending: [{ experimentId: EXP, assetId: rec.asset.id, kind: "recording", masterSha256: rec.asset.sha256 }] });
    const m = await labMotionBrandCallback({ action: "master", experimentId: EXP, assetId: rec.asset.id });
    expect(m).toMatchObject({ sha256: rec.asset.sha256, contentType: "video/webm" });
    await expect(labMotionBrandCallback({ action: "spec", experimentId: EXP, assetId: rec.asset.id, master: { width: 640, height: 360 }, posters: [poster.toString("base64")] })).rejects.toMatchObject({ status: 422 });
    await expect(labMotionBrandCallback({ action: "nope" })).rejects.toMatchObject({ status: 400 });
    const spec = (await labMotionBrandCallback({ action: "spec", experimentId: EXP, assetId: rec.asset.id, master, posters: [poster.toString("base64")] })) as Awaited<ReturnType<typeof import("@/lib/lab-brand/motion").motionSpec>>;
    expect(spec.variants.map((v) => [v.variant, v.width, v.height])).toEqual([["article", 1280, 720], ["download", 1920, 1080]]);
    expect(spec.variants.map((v) => [v.tone, v.band, v.position])).toEqual([["dark", null, "bottom-right"], ["dark", null, "bottom-right"]]);
    const body = (variant: (typeof spec.variants)[number], over: Record<string, unknown> = {}, result: Record<string, unknown> = {}) => ({
      action: "branded",
      experimentId: EXP,
      assetId: rec.asset.id,
      variant: variant.variant,
      masterSha256: spec.masterSha256,
      brandDigest: spec.brandDigest,
      master,
      plan: { width: variant.width, height: variant.height, tone: variant.tone, overlaySha256: variant.overlay.sha256, left: variant.overlay.left, top: variant.overlay.top, band: variant.band, ...over },
      job: { tool: "ffmpeg", argvSha256: "b".repeat(64) },
      result: { status: "ok", contentBase64: WEBM(`branded-${variant.variant}`).toString("base64"), verification: { ok: true, frames: 30, checked: 30, minInside: 20, maxOutside: 5, metadataStripped: true }, ...result },
    });
    const [article, download] = spec.variants;
    // What the CMS does not draw, or a copy that is the master or not checked on every frame, is refused and recorded.
    const refusals = [
      body(article!, { overlaySha256: "0".repeat(64) }),
      body(article!, { top: article!.overlay.top - 40 }),
      body(article!, {}, { verification: { ok: true, frames: 30, checked: 29, minInside: 20, maxOutside: 5, metadataStripped: true } }),
      body(article!, {}, { contentBase64: WEBM().toString("base64") }),
    ];
    for (const r of refusals) expect(await labMotionBrandCallback(r)).toMatchObject({ derivative: { status: "failed" }, complete: false });
    expect((await derivs(rec.asset.id)).map((r) => r.error)).toEqual([
      expect.stringContaining("not the one the CMS draws"),
      expect.stringContaining("not where the CMS places it"),
      expect.stringContaining("29 of 30"),
      expect.stringContaining("the master itself"),
    ]);
    // Three failures stop the pass from retrying this master with this branding until something changes.
    expect(((await labMotionBrandCallback({ action: "pending" })) as { pending: unknown[] }).pending).toEqual([]);
    await db.delete(schema.labMediaDerivative).where(eq(schema.labMediaDerivative.assetId, rec.asset.id));
    expect(await labMotionBrandCallback({ ...body(article!), result: { status: "failed", reason: "FFmpeg did not finish within 300s" } })).toMatchObject({ derivative: { status: "failed", error: "FFmpeg: FFmpeg did not finish within 300s" } });

    // One variant is not enough to publish: approval waits for every branded copy.
    expect(await labMotionBrandCallback(body(article!))).toMatchObject({ derivative: { status: "ready", variant: "article" }, complete: false, replay: false });
    expect(await labMotionBrandCallback(body(article!))).toMatchObject({ replay: true });
    await expect(media.approveAsset(OWNER, EXP, { assetId: rec.asset.id, altText: "Recording of the deploy run", caption: "The deploy, start to finish" }, deps)).rejects.toMatchObject({ status: 409 });
    expect(stored.size).toBe(0);
    expect(await labMotionBrandCallback(body(download!))).toMatchObject({ derivative: { status: "ready" }, complete: true });
    expect(((await labMotionBrandCallback({ action: "pending" })) as { pending: unknown[] }).pending).toEqual([]);

    const approved = await media.approveAsset(OWNER, EXP, { assetId: rec.asset.id, altText: "Recording of the deploy run", caption: "The deploy, start to finish" }, deps);
    const rows = (await derivs(rec.asset.id)).filter((r) => r.status !== "failed");
    expect(rows.map((r) => [r.variant, r.status, r.width, r.height]).sort()).toEqual([["article", "published", 1280, 720], ["download", "published", 1920, 1080]]);
    expect([...stored.keys()].sort()).toEqual(rows.map((r) => r.r2Key).sort());
    expect([...stored.keys()].every((k) => k.endsWith(".webm") && k.includes("/media/lab/"))).toBe(true);
    const masterBody = (await row(rec.asset.id)).body!;
    for (const b of stored.values()) expect(b.equals(masterBody)).toBe(false);
    expect(approved.r2Key).toBe(rows.find((r) => r.variant === "article")!.r2Key);
    expect(rows[0]!.transform).toEqual(expect.arrayContaining(["strip-metadata", `ffmpeg:ffmpeg:${"b".repeat(16)}`]));

    // New branding: the copies from the old branding are stale, so the pass lists the recording again.
    await brand.saveBrand(OWNER, { settings: { ...brand.DEFAULT_BRAND_INPUT, position: "top-left" } });
    expect(((await labMotionBrandCallback({ action: "pending" })) as { pending: { assetId: string }[] }).pending.map((p) => p.assetId)).toEqual([rec.asset.id]);
    await expect(labMotionBrandCallback(body(article!))).rejects.toMatchObject({ status: 409 });
    // Paused video branding lists nothing and refuses specs.
    await brand.saveBrand(OWNER, { settings: { ...brand.DEFAULT_BRAND_INPUT, apply: { image: true, gif: true, video: false } } });
    expect(await labMotionBrandCallback({ action: "pending" })).toEqual({ pending: [] });
    await expect(labMotionBrandCallback({ action: "spec", experimentId: EXP, assetId: rec.asset.id, master, posters: [poster.toString("base64")] })).rejects.toMatchObject({ status: 409 });
  });

  it("brand route: admin only, saves, previews and rolls back; bad logos refused", async () => {
    const req = (method = "GET", body?: unknown) =>
      new Request("https://jithendar.com/api/admin/lab/brand", { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const got = (await (await brandRoute.GET(req())).json()) as { active: { version: number; settings: { text: string; opacity: number } } };
    expect(got.active).toMatchObject({ version: 0, settings: { text: "MOKS-Labs", opacity: 0.45 } });
    const preview = await brandRoute.POST(req("POST", { action: "preview", settings: brand.DEFAULT_BRAND_INPUT, background: "light", device: "mobile" }));
    expect(preview.status).toBe(200);
    const png = Buffer.from(((await preview.json()) as { png: string }).png, "base64");
    expect((await sharp(png).metadata()).width).toBe(390);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64");
    expect((await brandRoute.POST(req("POST", { action: "save", settings: { ...brand.DEFAULT_BRAND_INPUT, logo: { type: "svg", base64: svg } } }))).status).toBe(422);
    expect((await brandRoute.POST(req("POST", { action: "save", settings: { ...brand.DEFAULT_BRAND_INPUT, opacity: 2 } }))).status).toBe(400);
    expect((await brandRoute.POST(req("POST", { action: "save", settings: { ...brand.DEFAULT_BRAND_INPUT, opacity: 0.6 } }))).status).toBe(200);
    expect((await brandRoute.POST(req("POST", { action: "rollback", version: 9 }))).status).toBe(404);
    currentUser = { ...ADMIN, role: "author" };
    expect((await brandRoute.GET(req())).status).toBe(403);
    expect((await brandRoute.POST(req("POST", { action: "save", settings: brand.DEFAULT_BRAND_INPUT }))).status).toBe(403);
    const audits = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action like 'lab.brand.%'`)).map((r) => r.action);
    expect(audits).toEqual(["lab.brand.saved"]);
  });

  it("migration 0130: idempotent; rollback refuses while media exist", async () => {
    const statements = (file: string) => readFileSync(file, "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean);
    const exec = async (file: string) => {
      for (const s of statements(file)) await db.execute(sql.raw(s));
    };
    const UP = path.resolve(migrationsDir(), "0130_lab_media.sql");
    const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0130_lab_media.down.sql");
    expect(existsSync(DOWN)).toBe(true);
    const hasTable = async (n: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${n}`)).length > 0;
    await exec(UP);
    // 0139 (branded copies) refers to these tables, so it is rolled back first.
    await exec(path.resolve(migrationsDir(), "..", "rollback", "0139_lab_brand.down.sql"));
    await exec(DOWN);
    expect(await hasTable("lab_media_asset")).toBe(false);
    expect(await hasTable("lab_benchmark_raw")).toBe(true);
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0130_lab_media.sql'`))).toHaveLength(0);
    await exec(UP);
    await media.renderSummaryChart(OWNER, EXP, chartReq(), deps);
    await expect(exec(DOWN)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/quarantine or export it before dropping/) } });
    expect(await hasTable("lab_media_asset")).toBe(true);
  });
});
