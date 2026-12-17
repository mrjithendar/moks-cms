import { runtimeEnv } from "@/lib/runtime-env";
import { createHash } from "node:crypto";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { PostError } from "@/lib/posts";
import { SeoApiError } from "@/lib/seo-intel/http";
import type { Actor } from "@/lib/lab-cloud/cloud-audit";
import { brandAsset, isKnownDerivative, retireDerivatives, type BrandOutcome } from "@/lib/lab-brand/service";
import type { RawRecord, Summary } from "../benchmark/analysis";
import { altText, caption, chartBase, chartData, chartInput, renderChart, verifyAgainstRaw, type ChartRequest } from "./charts";
import {
  CAPTURED_KINDS,
  HOLD_DAYS,
  KINDS,
  MEDIA_VERSION,
  RETENTION_DAYS,
  checkFile,
  displayFindings,
  redactText,
  renderTerminal,
  sha256,
  type Finding,
  type MediaKind,
} from "./safety";

/**
 * Experiment media (KAN-215, D-420): register what the recipe runner captured during a run, render charts from a
 * validated benchmark summary, record clips and GIFs that a bounded FFmpeg job rendered offline, and let a reviewer
 * approve (publish its MOKS-Labs branded copies to R2, D-430) or quarantine each one. Captures are recorded after the run's Job has finished and cleaned up,
 * so nothing here can hold cleanup back. Rendering never changes a captured file or the raw results it came from.
 *
 * Rollback switches: LAB_MEDIA=off stops every new capture, render and chart (approve and quarantine still work);
 * LAB_MEDIA_KINDS lists the kinds that may be produced (default: all).
 */

export type Storage = { put(key: string, body: Buffer, contentType: string): Promise<void>; del(key: string): Promise<void> };
export type MediaDeps = { env?: Record<string, string | undefined>; storage?: Storage; now?: Date };

const defaultStorage: Storage = {
  async put(key, body, contentType) {
    const { putObject } = await import("@/lib/storage");
    await putObject(key, body, { contentType, cacheControl: "private, max-age=0, no-store", contentMd5: createHash("md5").update(body).digest("base64") });
  },
  async del(key) {
    const { deleteObject } = await import("@/lib/storage");
    await deleteObject(key);
  },
};

const DAY = 86_400_000;
const HEX64 = /^[0-9a-f]{64}$/;
const CAPTURE_PHASES = ["running", "destroying", "verifying", "completed", "cleanup_failed"];

/** Which kinds may be produced now; throws 503 when media generation is switched off for this kind. */
export function assertEnabled(kind: MediaKind, env: Record<string, string | undefined> = process.env) {
  if ((env.LAB_MEDIA ?? "").trim().toLowerCase() === "off") throw new SeoApiError("Lab media generation is switched off (LAB_MEDIA=off).", 503, "lab_media_off");
  const list = (env.LAB_MEDIA_KINDS ?? "").trim();
  if (list && !list.split(",").map((k) => k.trim()).includes(kind)) throw new SeoApiError(`Lab ${kind} generation is switched off (not in LAB_MEDIA_KINDS).`, 503, "lab_media_kind_off");
}

const display = z.object({ kind: z.string().max(40), number: z.number().int().nullish(), session: z.string().max(40).nullish() }).strict();
const recipeRef = z.object({ id: z.string().max(120), version: z.string().max(40), step: z.string().max(120) }).strict();

export const captureInput = z
  .object({
    runId: z.string().uuid(),
    kind: z.enum(CAPTURED_KINDS as [MediaKind, ...MediaKind[]]),
    capturedAt: z.string().datetime({ offset: true }),
    display: display.nullish(),
    recipe: recipeRef,
    /** The artefact as the runner listed it in its evidence: name and sha256 of the captured file or step output. */
    artifact: z.object({ name: z.string().max(200), sha256: z.string().regex(HEX64) }).strict(),
    /** Screenshot or recording bytes, base64; a terminal capture sends `text` instead. */
    contentBase64: z.string().max(30_000_000).optional(),
    text: z.string().max(400_000).optional(),
    /** A screenshot's page text, captured with it, used to check it for sensitive details. */
    textLayer: z.string().max(400_000).nullish(),
    title: z.string().trim().max(200).optional(),
  })
  .strict();

export const renderInput = z
  .object({
    runId: z.string().uuid(),
    kind: z.enum(["clip", "gif"]),
    sourceAssetId: z.string().uuid(),
    renderedAt: z.string().datetime({ offset: true }),
    job: z.object({ tool: z.string().max(80), argvSha256: z.string().regex(HEX64), limits: z.record(z.string(), z.number()) }).strict(),
    result: z.discriminatedUnion("status", [
      z.object({ status: z.literal("ok"), contentBase64: z.string().max(30_000_000) }).strict(),
      z.object({ status: z.literal("failed"), reason: z.string().trim().min(3).max(500) }).strict(),
    ]),
  })
  .strict();

export const approveInput = z.object({ assetId: z.string().uuid(), altText: z.string().trim().min(10).max(2000).optional(), caption: z.string().trim().min(10).max(1000).optional() }).strict();
export const quarantineInput = z.object({ assetId: z.string().uuid(), reason: z.string().trim().min(5).max(500) }).strict();
export const regenerateInput = z.object({ assetId: z.string().uuid(), reason: z.string().trim().min(5).max(500) }).strict();
export { chartBase, chartInput };

type Row = typeof schema.labMediaAsset.$inferSelect;
export type AssetView = Omit<Row, "body"> & { hasBody: boolean };
const view = (r: Row): AssetView => {
  const { body, ...rest } = r;
  return { ...rest, hasBody: Boolean(body && body.length) };
};
const who = (a: Actor) => a.label;
const plus = (d: Date, days: number) => new Date(d.getTime() + days * DAY);

async function runFor(experimentId: string, runId: string) {
  const db = await getDb();
  const [run] = await db.select().from(schema.labExperimentRun).where(and(eq(schema.labExperimentRun.id, runId), eq(schema.labExperimentRun.experimentId, experimentId)));
  if (!run) throw new PostError("No such run for this experiment.", 404);
  return run;
}

async function existing(runId: string, kind: string, sha: string) {
  const db = await getDb();
  const [row] = await db.select().from(schema.labMediaAsset).where(and(eq(schema.labMediaAsset.runId, runId), eq(schema.labMediaAsset.kind, kind), eq(schema.labMediaAsset.sha256, sha)));
  return row ?? null;
}

type Insert = typeof schema.labMediaAsset.$inferInsert;
async function insert(values: Insert): Promise<Row> {
  const db = await getDb();
  const [row] = await db.insert(schema.labMediaAsset).values(values).onConflictDoNothing().returning();
  if (row) return row;
  const again = values.sha256 ? await existing(values.runId, values.kind, values.sha256) : null;
  if (!again) throw new PostError("The asset could not be stored.", 409);
  return again;
}

export type Registered = { asset: AssetView; blocked: boolean; findings: Finding[]; replay: boolean };

/**
 * Record one capture the recipe runner made during a run. A terminal capture is redacted and drawn offline; a
 * screenshot or recording must be byte-for-byte the artefact the runner listed. Anything unsafe (personal session, no
 * isolated display, sensitive text, wrong type, oversized) is recorded as quarantined without its bytes.
 */
export async function registerCapture(actor: Actor, experimentId: string, raw: z.input<typeof captureInput>, deps: MediaDeps = {}): Promise<Registered> {
  const input = captureInput.parse(raw);
  assertEnabled(input.kind, await runtimeEnv(deps.env));
  const now = deps.now ?? new Date();
  const run = await runFor(experimentId, input.runId);
  if (!CAPTURE_PHASES.includes(run.phase)) throw new PostError("The run has not started its workload: there is nothing to capture yet.", 409);
  const at = new Date(input.capturedAt);
  if (at < run.startedAt || at.getTime() > now.getTime() + 60_000) throw new PostError("The capture time is outside the run.", 409);

  let bytes: Buffer;
  let redactions = 0;
  if (input.kind === "terminal") {
    if (typeof input.text !== "string") throw new PostError("A terminal capture sends its text.", 422);
    if (sha256(input.text) !== input.artifact.sha256) throw new PostError("The text is not the output the runner recorded (checksum differs).", 409);
    const red = redactText(input.text);
    redactions = red.redactions;
    bytes = Buffer.from(renderTerminal(red.text, input.title ?? `${input.recipe.id} · ${input.recipe.step}`), "utf8");
  } else {
    if (!input.contentBase64) throw new PostError(`A ${input.kind} capture sends its bytes.`, 422);
    bytes = Buffer.from(input.contentBase64, "base64");
    if (sha256(bytes) !== input.artifact.sha256) throw new PostError("The file is not the artefact the runner captured (checksum differs).", 409);
  }
  if (await isKnownDerivative(sha256(bytes))) throw new PostError("This file is a MOKS-Labs branded copy, not an original capture: send the unbranded original.", 409);
  const file = checkFile(input.kind, bytes, { textLayer: input.textLayer });
  const findings = [...displayFindings(input.kind, input.display), ...file.findings];
  const blocked = findings.length > 0;
  const prior = await existing(run.id, input.kind, file.sha256);
  if (prior) return { asset: view(prior), blocked: prior.status === "quarantined", findings: (prior.safety.findings as Finding[]) ?? [], replay: true };
  const days = blocked ? HOLD_DAYS : RETENTION_DAYS[input.kind];
  const row = await insert({
    experimentId,
    runId: run.id,
    kind: input.kind,
    origin: "captured",
    status: blocked ? "quarantined" : "pending_review",
    revision: `${input.recipe.id}@${input.recipe.version}/${input.recipe.step}#${input.artifact.sha256.slice(0, 12)}`,
    source: { run: run.id, recipe: input.recipe, artifact: input.artifact, display: input.display ?? null, sourceDigest: run.sourceDigest, generator: MEDIA_VERSION },
    sha256: file.sha256,
    bytes: file.bytes,
    contentType: file.contentType ?? "application/octet-stream",
    body: blocked ? null : bytes,
    altText: input.kind === "terminal" ? `Terminal output of ${input.recipe.id}, step ${input.recipe.step}${redactions ? `, ${redactions} sensitive detail(s) redacted` : ""}.` : null,
    caption: null,
    safety: { ok: !blocked, findings, checkedAt: now.toISOString(), version: MEDIA_VERSION },
    redactions,
    capturedAt: at,
    retentionDays: days,
    deleteAfter: plus(now, days),
    quarantinedBy: blocked ? "lab-media-checks" : null,
    quarantinedAt: blocked ? now : null,
    quarantineReason: blocked ? `Blocked at capture: ${findings.map((f) => f.code).join(", ")}` : null,
    createdBy: who(actor),
    createdAt: now,
    updatedAt: now,
  });
  await audit(actor, blocked ? "lab.media.capture.blocked" : "lab.media.capture.recorded", experimentId, { asset: row.id, run: run.id, kind: input.kind, sha256: file.sha256, findings: findings.map((f) => f.code), redactions }, { severity: blocked ? "warning" : undefined });
  return { asset: view(row), blocked, findings, replay: false };
}

/**
 * Record a clip or GIF rendered offline by a bounded FFmpeg job from a captured recording. A failed render is recorded
 * as failed and changes nothing else: the recording and the run's raw results stay as they are.
 */
export async function registerRender(actor: Actor, experimentId: string, raw: z.input<typeof renderInput>, deps: MediaDeps = {}): Promise<Registered> {
  const input = renderInput.parse(raw);
  assertEnabled(input.kind, await runtimeEnv(deps.env));
  const now = deps.now ?? new Date();
  const run = await runFor(experimentId, input.runId);
  const db = await getDb();
  const [src] = await db.select().from(schema.labMediaAsset).where(and(eq(schema.labMediaAsset.id, input.sourceAssetId), eq(schema.labMediaAsset.runId, run.id)));
  if (!src || src.kind !== "recording") throw new PostError("The source must be a recording captured in this run.", 404);
  if (src.status === "quarantined" || src.status === "failed" || src.status === "retired") throw new PostError(`The source recording is ${src.status}: nothing may be rendered from it.`, 409);
  const base = {
    experimentId,
    runId: run.id,
    kind: input.kind,
    origin: "rendered" as const,
    revision: `${src.revision}>${input.kind}`,
    source: { run: run.id, recording: src.id, recordingSha256: src.sha256, job: input.job, generator: MEDIA_VERSION },
    renderedAt: new Date(input.renderedAt),
    createdBy: who(actor),
    createdAt: now,
    updatedAt: now,
  };
  if (input.result.status === "failed") {
    const row = await insert({ ...base, status: "failed", failure: input.result.reason, retentionDays: HOLD_DAYS, deleteAfter: plus(now, HOLD_DAYS), safety: { ok: false, findings: [], version: MEDIA_VERSION } });
    await audit(actor, "lab.media.render.failed", experimentId, { asset: row.id, kind: input.kind, recording: src.id, reason: input.result.reason }, { severity: "notice" });
    return { asset: view(row), blocked: false, findings: [], replay: false };
  }
  const bytes = Buffer.from(input.result.contentBase64, "base64");
  if (await isKnownDerivative(sha256(bytes))) throw new PostError("This file is a MOKS-Labs branded copy, not an original render: send the unbranded original.", 409);
  const file = checkFile(input.kind, bytes);
  const blocked = !file.ok;
  const prior = await existing(run.id, input.kind, file.sha256);
  if (prior) return { asset: view(prior), blocked: prior.status === "quarantined", findings: (prior.safety.findings as Finding[]) ?? [], replay: true };
  const days = blocked ? HOLD_DAYS : RETENTION_DAYS[input.kind];
  const row = await insert({
    ...base,
    status: blocked ? "quarantined" : "pending_review",
    sha256: file.sha256,
    bytes: file.bytes,
    contentType: file.contentType ?? "application/octet-stream",
    body: blocked ? null : bytes,
    safety: { ok: !blocked, findings: file.findings, checkedAt: now.toISOString(), version: MEDIA_VERSION },
    retentionDays: days,
    deleteAfter: plus(now, days),
    quarantinedBy: blocked ? "lab-media-checks" : null,
    quarantinedAt: blocked ? now : null,
    quarantineReason: blocked ? `Blocked at render: ${file.findings.map((f) => f.code).join(", ")}` : null,
  });
  await audit(actor, blocked ? "lab.media.render.blocked" : "lab.media.render.recorded", experimentId, { asset: row.id, kind: input.kind, recording: src.id, sha256: file.sha256, findings: file.findings.map((f) => f.code) }, { severity: blocked ? "warning" : undefined });
  return { asset: view(row), blocked, findings: file.findings, replay: false };
}

async function chartFrom(actor: Actor, experimentId: string, req: ChartRequest, deps: MediaDeps): Promise<Registered> {
  assertEnabled("chart", await runtimeEnv(deps.env));
  const now = deps.now ?? new Date();
  const db = await getDb();
  const [sum] = await db.select().from(schema.labBenchmarkSummary).where(and(eq(schema.labBenchmarkSummary.id, req.summaryId), eq(schema.labBenchmarkSummary.experimentId, experimentId)));
  if (!sum) throw new PostError("No such benchmark summary for this experiment.", 404);
  if (sum.status !== "valid") throw new PostError(`The summary is ${sum.status}: charts are drawn only from validated measurements.`, 409);
  const [raw] = await db.select().from(schema.labBenchmarkRaw).where(eq(schema.labBenchmarkRaw.id, sum.rawId));
  if (!raw) throw new PostError("The summary's raw results are missing.", 409);
  const summary = sum.summary as Summary;
  if (summary.rawDigest !== raw.rawDigest) throw new PostError("The summary does not match its raw results.", 409);
  let data;
  try {
    data = chartData(summary, req);
  } catch (e) {
    throw new PostError(e instanceof Error ? e.message : "Nothing to chart.", 422);
  }
  const mismatches = verifyAgainstRaw(data, raw.records as RawRecord[]);
  if (mismatches.length) throw new SeoApiError("The chart's values do not match the raw metrics.", 409, "lab_media_chart_mismatch", mismatches.slice(0, 20).map((m) => `${m.runtime} ${m.memoryMb} MB ${m.payload}: chart ${m.chart} (n=${m.chartN}), raw ${m.raw} (n=${m.rawN})`));
  const source = { runId: raw.runId, summaryId: sum.id, analysisVersion: sum.analysisVersion };
  const cap = caption(data, source);
  const svg = Buffer.from(renderChart(data, cap), "utf8");
  const file = checkFile("chart", svg);
  if (!file.ok) throw new SeoApiError("The rendered chart failed its own checks.", 500, "lab_media_chart_unsafe", file.findings.map((f) => f.code));
  const prior = await existing(raw.runId, "chart", file.sha256);
  if (prior && prior.status !== "retired") return { asset: view(prior), blocked: false, findings: [], replay: true };
  const row = await insert({
    experimentId,
    runId: raw.runId,
    kind: "chart",
    origin: "rendered",
    status: "pending_review",
    revision: `summary:${sum.id}@${sum.analysisVersion}#${raw.rawDigest.slice(0, 12)}`,
    source: { run: raw.runId, raw: raw.id, rawDigest: raw.rawDigest, summary: sum.id, analysisVersion: sum.analysisVersion, verifiedAgainstRaw: true, generator: MEDIA_VERSION },
    chartInput: { request: req, unit: data.unit, title: data.title, points: data.points },
    sha256: file.sha256,
    bytes: file.bytes,
    contentType: "image/svg+xml",
    body: svg,
    altText: altText(data),
    caption: cap,
    safety: { ok: true, findings: [], checkedAt: now.toISOString(), version: MEDIA_VERSION },
    renderedAt: now,
    retentionDays: RETENTION_DAYS.chart,
    deleteAfter: plus(now, RETENTION_DAYS.chart),
    createdBy: who(actor),
    createdAt: now,
    updatedAt: now,
  });
  await audit(actor, "lab.media.chart.rendered", experimentId, { asset: row.id, summary: sum.id, raw: raw.id, metric: req.metric, statistic: req.statistic, start: req.start, points: data.points.length }, {});
  return { asset: view(row), blocked: false, findings: [], replay: false };
}

/** Draw a chart from a validated summary, after checking every plotted value against the raw records. */
export async function renderSummaryChart(actor: Actor, experimentId: string, raw: z.input<typeof chartInput>, deps: MediaDeps = {}): Promise<Registered> {
  return chartFrom(actor, experimentId, chartInput.parse(raw), deps);
}

async function assetFor(experimentId: string, assetId: string): Promise<Row> {
  const db = await getDb();
  const [row] = await db.select().from(schema.labMediaAsset).where(and(eq(schema.labMediaAsset.id, assetId), eq(schema.labMediaAsset.experimentId, experimentId)));
  if (!row) throw new PostError("No such media asset for this experiment.", 404);
  return row;
}

/**
 * Approve an asset: re-check it, then publish its MOKS-Labs branded copies (D-430). The master never leaves the CMS: it
 * stays private in the database, and only derivatives drawn from it go to R2. Clips and recordings are published from
 * the branded copies the Lab Manager's FFmpeg job sent back (D-432); until those arrive they cannot be approved.
 */
export async function approveAsset(actor: Actor, experimentId: string, raw: z.input<typeof approveInput>, deps: MediaDeps = {}): Promise<AssetView> {
  const input = approveInput.parse(raw);
  const now = deps.now ?? new Date();
  const storage = deps.storage ?? defaultStorage;
  const row = await assetFor(experimentId, input.assetId);
  if (row.status !== "pending_review") throw new PostError(`The asset is ${row.status}: only assets waiting for review can be approved.`, 409);
  if (!row.body || !row.contentType) throw new PostError("The asset has no file to approve.", 409);
  const recheck = checkFile(row.kind as MediaKind, row.body, { textLayer: row.kind === "screenshot" ? "" : undefined });
  const findings = recheck.findings.filter((f) => f.code !== "no_text_layer");
  if (recheck.sha256 !== row.sha256 || findings.length) {
    await quarantineAsset({ id: null, label: "lab-media-checks" }, experimentId, { assetId: row.id, reason: `Failed the check before approval: ${findings.map((f) => f.code).join(", ") || "checksum changed"}` }, deps);
    throw new PostError("The asset failed its check before approval and was quarantined.", 409);
  }
  if (row.kind === "chart") {
    const db = await getDb();
    const summaryId = String((row.source as { summary?: string }).summary ?? "");
    const [sum] = await db.select({ status: schema.labBenchmarkSummary.status }).from(schema.labBenchmarkSummary).where(eq(schema.labBenchmarkSummary.id, summaryId));
    if (sum?.status !== "valid") throw new PostError("The chart's summary is no longer valid: regenerate the chart from the current summary.", 409);
  }
  const alt = input.altText ?? row.altText;
  const cap = input.caption ?? row.caption;
  if (!alt || !cap) throw new PostError("Give the alt text and caption before approving.", 422);
  const branded = await brandAsset(actor, row, { storage, now });
  const key = branded.published.find((d) => d.variant === "article")?.r2Key ?? null;
  if (!key) throw new PostError("The branded article copy was not published.", 409);
  const db = await getDb();
  const [updated] = await db
    .update(schema.labMediaAsset)
    .set({ status: "approved", r2Key: key, altText: alt, caption: cap, approvedBy: who(actor), approvedAt: now, updatedAt: now })
    .where(and(eq(schema.labMediaAsset.id, row.id), eq(schema.labMediaAsset.status, "pending_review")))
    .returning();
  if (!updated) {
    await retireDerivatives(row.id, { storage, now });
    throw new PostError("The asset changed while it was being approved.", 409);
  }
  await audit(actor, "lab.media.approved", experimentId, {
    asset: row.id,
    kind: row.kind,
    sha256: row.sha256,
    r2Key: key,
    brand: { version: branded.brand.version, digest: branded.brand.digest, published: branded.published.map((d) => ({ variant: d.variant, sha256: d.sha256 })) },
  }, {});
  return view(updated);
}

/**
 * Brand an approved asset again from its private master: after the branding settings change, or to replace a copy.
 * The new copies are published before the old ones are removed, and the master is never changed (D-430).
 */
export async function rebrandAsset(actor: Actor, experimentId: string, raw: z.input<typeof regenerateInput>, deps: MediaDeps = {}): Promise<{ asset: AssetView; outcome: BrandOutcome }> {
  const input = regenerateInput.parse(raw);
  const now = deps.now ?? new Date();
  const storage = deps.storage ?? defaultStorage;
  const row = await assetFor(experimentId, input.assetId);
  if (row.status !== "approved") throw new PostError(`The asset is ${row.status}: only approved assets have public copies to regenerate.`, 409);
  const outcome = await brandAsset(actor, row, { storage, now });
  const key = outcome.published.find((d) => d.variant === "article")?.r2Key ?? null;
  if (!key) throw new PostError("The branded article copy was not published.", 409);
  const db = await getDb();
  const [updated] = await db.update(schema.labMediaAsset).set({ r2Key: key, updatedAt: now }).where(and(eq(schema.labMediaAsset.id, row.id), eq(schema.labMediaAsset.status, "approved"))).returning();
  if (!updated) {
    await retireDerivatives(row.id, { storage, now });
    throw new PostError("The asset changed while it was being branded.", 409);
  }
  await audit(actor, "lab.media.rebranded", experimentId, { asset: row.id, reason: input.reason, brandVersion: outcome.brand.version, brandDigest: outcome.brand.digest, replay: outcome.replay }, {});
  return { asset: view(updated), outcome };
}

/** Quarantine an asset: remove its R2 copy, keep its source data for a reviewed regeneration. */
export async function quarantineAsset(actor: Actor, experimentId: string, raw: z.input<typeof quarantineInput>, deps: MediaDeps = {}): Promise<AssetView> {
  const input = quarantineInput.parse(raw);
  const now = deps.now ?? new Date();
  const storage = deps.storage ?? defaultStorage;
  const row = await assetFor(experimentId, input.assetId);
  if (row.status === "quarantined") return view(row);
  if (row.status === "failed") throw new PostError("A failed render has no file to quarantine.", 409);
  if (row.r2Key && !row.r2Key.includes(`/${row.id}/`)) await storage.del(row.r2Key);
  const retired = await retireDerivatives(row.id, { storage, now });
  const db = await getDb();
  const [updated] = await db
    .update(schema.labMediaAsset)
    .set({ status: "quarantined", r2Key: null, quarantinedBy: who(actor), quarantinedAt: now, quarantineReason: input.reason, deleteAfter: plus(now, Math.max(HOLD_DAYS, 1)), updatedAt: now })
    .where(eq(schema.labMediaAsset.id, row.id))
    .returning();
  if (!updated) throw new PostError("The asset could not be quarantined.", 409);
  await audit(actor, "lab.media.quarantined", experimentId, { asset: row.id, kind: row.kind, removedFromR2: Boolean(row.r2Key) || retired > 0, derivativesRetired: retired, reason: input.reason }, { severity: "warning" });
  return view(updated);
}

/**
 * Regenerate a chart after review: draw it again from the current valid summary of the same raw results (the summary
 * may have been regenerated, D-419), and retire the old asset. Its R2 copy, if any, is removed.
 */
export async function regenerateChart(actor: Actor, experimentId: string, raw: z.input<typeof regenerateInput>, deps: MediaDeps = {}): Promise<Registered> {
  const input = regenerateInput.parse(raw);
  const storage = deps.storage ?? defaultStorage;
  const now = deps.now ?? new Date();
  const row = await assetFor(experimentId, input.assetId);
  if (row.kind !== "chart" || !row.chartInput) throw new PostError("Only charts are regenerated here; captures are taken again by a new run.", 422);
  const db = await getDb();
  const rawId = String((row.source as { raw?: string }).raw ?? "");
  const [current] = await db
    .select({ id: schema.labBenchmarkSummary.id })
    .from(schema.labBenchmarkSummary)
    .where(and(eq(schema.labBenchmarkSummary.rawId, rawId), eq(schema.labBenchmarkSummary.status, "valid")))
    .orderBy(desc(schema.labBenchmarkSummary.createdAt))
    .limit(1);
  if (!current) throw new PostError("There is no valid summary of these raw results to draw from: regenerate the summary first.", 409);
  const req = { ...((row.chartInput as { request: ChartRequest }).request), summaryId: current.id };
  if (row.status !== "retired") {
    if (row.r2Key && !row.r2Key.includes(`/${row.id}/`)) await storage.del(row.r2Key);
    await retireDerivatives(row.id, { storage, now });
    await db.update(schema.labMediaAsset).set({ status: "retired", r2Key: null, updatedAt: now }).where(eq(schema.labMediaAsset.id, row.id));
  }
  const out = await chartFrom(actor, experimentId, req, deps);
  await audit(actor, "lab.media.chart.regenerated", experimentId, { from: row.id, to: out.asset.id, summary: current.id, reason: input.reason }, {});
  return out;
}

/** Remove the bytes (and R2 copy) of every asset past its retention date. Returns how many were expired. */
export async function expireMedia(deps: MediaDeps = {}): Promise<number> {
  const now = deps.now ?? new Date();
  const storage = deps.storage ?? defaultStorage;
  const db = await getDb();
  const due = await db
    .select({ id: schema.labMediaAsset.id, r2Key: schema.labMediaAsset.r2Key, status: schema.labMediaAsset.status })
    .from(schema.labMediaAsset)
    .where(and(lt(schema.labMediaAsset.deleteAfter, now), sql`(${schema.labMediaAsset.body} IS NOT NULL OR ${schema.labMediaAsset.r2Key} IS NOT NULL)`));
  for (const r of due) {
    if (r.r2Key && !r.r2Key.includes(`/${r.id}/`)) await storage.del(r.r2Key);
    await retireDerivatives(r.id, { storage, now });
    await db
      .update(schema.labMediaAsset)
      .set({ body: null, r2Key: null, status: r.status === "failed" ? "failed" : r.status === "quarantined" ? "quarantined" : "retired", updatedAt: now })
      .where(eq(schema.labMediaAsset.id, r.id));
  }
  return due.length;
}

/** Every asset of an experiment, newest first, without bytes. */
export async function mediaView(experimentId: string): Promise<{ assets: AssetView[]; kinds: readonly string[]; version: string }> {
  const db = await getDb();
  const rows = await db.select().from(schema.labMediaAsset).where(eq(schema.labMediaAsset.experimentId, experimentId)).orderBy(desc(schema.labMediaAsset.createdAt));
  return { assets: rows.map(view), kinds: KINDS, version: MEDIA_VERSION };
}

/** One asset's bytes, for an administrator to review. Quarantined assets keep no bytes when blocked at capture. */
export async function mediaFile(experimentId: string, assetId: string): Promise<{ body: Buffer; contentType: string; status: string; sha256: string }> {
  const row = await assetFor(experimentId, assetId);
  if (!row.body || !row.contentType || !row.sha256) throw new PostError("This asset has no stored file.", 404);
  return { body: row.body, contentType: row.contentType, status: row.status, sha256: row.sha256 };
}

