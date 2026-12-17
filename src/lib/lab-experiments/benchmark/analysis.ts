import { createHash } from "node:crypto";
import { z } from "zod";
import { describe, differenceInterval, type Distribution } from "./stats";

/**
 * Analysis of the Python vs Go Lambda benchmark (KAN-214, D-419). Pure: raw records in, summary out. The summary says
 * only what the measured configurations show; it never names a winner beyond a measured cell, and it keeps measured
 * spend apart from per-million estimates.
 *
 * Versions: a summary records the analysis version that made it. Changing how anything is computed means a new
 * version; summaries are regenerated from the immutable raw records with the last validated version (ANALYSES).
 */
export const ANALYSIS_VERSION = "lab-bench/v1";
export const MIN_COLD_STARTS = 10;

const HEX64 = /^[0-9a-f]{64}$/;
const RUNTIMES = ["go", "py"] as const;
export type Runtime = (typeof RUNTIMES)[number];

export const rawRecord = z
  .object({
    round: z.number().int().min(1),
    seq: z.number().int().min(0),
    index: z.number().int().min(0),
    memoryMb: z.number().int().positive(),
    payload: z.string().regex(/^[a-z0-9-]{1,40}$/),
    intended: z.enum(["cold", "warm"]),
    runtime: z.enum(RUNTIMES),
    function: z.string().max(140),
    status: z.enum(["ok", "error", "throttled", "mismatch"]),
    clientMs: z.number().nonnegative(),
    expectedDigest: z.string().regex(HEX64),
    outputDigest: z.string().regex(HEX64).nullable(),
    requestId: z.string().max(80).optional(),
    durationMs: z.number().nonnegative().optional(),
    billedMs: z.number().int().nonnegative().optional(),
    maxMemoryMb: z.number().int().nonnegative().optional(),
    initMs: z.number().nonnegative().nullable().optional(),
    kind: z.enum(["cold", "warm"]).optional(),
  })
  .strict();
export type RawRecord = z.infer<typeof rawRecord>;

export const benchmarkMatrix = z
  .object({
    experimentId: z.string().min(3).max(80),
    region: z.string().min(3).max(30),
    architecture: z.enum(["arm64", "x86_64"]),
    concurrency: z.number().int().min(1),
    memoryMb: z.array(z.number().int().positive()).min(1),
    excluded: z.array(z.object({ memoryMb: z.number().int().positive(), reason: z.string().max(300) }).strict()).default([]),
    payloads: z.array(z.string()).min(1),
    runtimes: z.object({ go: z.string().max(80), py: z.string().max(80) }).strict(),
    repeats: z.object({ independentRounds: z.number().int().min(1), coldStartsPerCell: z.number().int().min(0), warmRequestsPerCell: z.number().int().min(0) }).strict(),
  })
  .strict();
export type BenchmarkMatrix = z.infer<typeof benchmarkMatrix>;

export const buildInfo = z
  .object({
    generator: z.string().max(40),
    sourceDigest: z.string().regex(HEX64),
    flags: z.record(z.string(), z.string().max(300)).default({}),
    packages: z.object({ go: z.object({ bytes: z.number().int().positive(), sha256: z.string().regex(HEX64) }).strict(), py: z.object({ bytes: z.number().int().positive(), sha256: z.string().regex(HEX64) }).strict() }).strict(),
  })
  .strict();
export type BuildInfo = z.infer<typeof buildInfo>;

export const pricingInput = z
  .object({
    source: z.string().min(3).max(300),
    asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    region: z.string().min(3).max(30),
    architecture: z.enum(["arm64", "x86_64"]),
    usdPerGbSecond: z.number().positive(),
    usdPerMillionRequests: z.number().nonnegative(),
  })
  .strict();
export type Pricing = z.infer<typeof pricingInput>;

export type MeasuredSpend = { usd: number; billingLines: number; source: string };
export type Flag = { code: "missing_data" | "insufficient_cold_starts" | "throttling" | "errors" | "outliers" | "intended_cold_observed_warm" | "no_report_line"; detail: string };
export type Cell = {
  memoryMb: number;
  payload: string;
  runtime: Runtime;
  start: "cold" | "warm";
  planned: number;
  failures: { error: number; throttled: number };
  billedMs: Distribution;
  durationMs: Distribution;
  initMs: Distribution | null;
  clientMs: Distribution;
  maxMemoryMb: Distribution;
};
export type Comparison = { memoryMb: number; payload: string; start: "cold" | "warm"; metric: "billedMs"; goMinusPyMs: number | null; ci95: [number, number] | null; reading: string };
export type Summary = {
  analysisVersion: string;
  rawDigest: string;
  experimentId: string;
  status: "valid" | "rejected";
  rejections: string[];
  configuration: { region: string; architecture: string; concurrency: number; payloads: string[]; memoryMb: number[]; excluded: { memoryMb: number; reason: string }[]; runtimes: Record<Runtime, string>; build: BuildInfo };
  counts: { records: number; ok: number; error: number; throttled: number; mismatch: number; observedCold: number; observedWarm: number; planned: number };
  cells: Cell[];
  comparisons: Comparison[];
  cost: { measured: MeasuredSpend | null; estimates: { memoryMb: number; payload: string; runtime: Runtime; perMillionUsd: number }[]; basis: string | null; note: string };
  flags: Flag[];
  methodology: string[];
  limitations: string[];
};

export function rawDigest(records: readonly RawRecord[]): string {
  const canon = [...records].sort((a, b) => a.seq - b.seq).map((r) => JSON.stringify(r, Object.keys(r).sort()));
  return createHash("sha256").update(canon.join("\n")).digest("hex");
}

const round = (x: number, d = 6) => Math.round(x * 10 ** d) / 10 ** d;
const observedKind = (r: RawRecord): "cold" | "warm" => (r.initMs !== undefined && r.initMs !== null ? "cold" : "warm");

export function analyse(input: { matrix: BenchmarkMatrix; build: BuildInfo; records: RawRecord[]; pricing?: Pricing | null; measuredSpend?: MeasuredSpend | null }): Summary {
  const matrix = benchmarkMatrix.parse(input.matrix);
  const build = buildInfo.parse(input.build);
  const records = z.array(rawRecord).parse(input.records);
  const rejections: string[] = [];
  const flags: Flag[] = [];

  // Integrity: everything must belong to the matrix, once.
  const seqs = new Set<number>();
  for (const r of records) {
    if (seqs.has(r.seq)) rejections.push(`Record seq ${r.seq} appears twice.`);
    seqs.add(r.seq);
    if (!matrix.memoryMb.includes(r.memoryMb)) rejections.push(`Record seq ${r.seq}: ${r.memoryMb} MB is not in the matrix.`);
    if (!matrix.payloads.includes(r.payload)) rejections.push(`Record seq ${r.seq}: payload ${r.payload} is not in the matrix.`);
  }
  // Equal output: every successful response must equal the expected fixture output, for both runtimes.
  const mismatches = records.filter((r) => r.status === "mismatch" || (r.status === "ok" && r.outputDigest !== r.expectedDigest));
  if (mismatches.length) {
    const first = mismatches[0]!;
    rejections.push(`Unequal handler output: ${mismatches.length} response(s) differ from the expected output (first: ${first.runtime}, ${first.memoryMb} MB, ${first.payload}, seq ${first.seq}). No timing from this run is used.`);
  }
  const expectedByPayload = new Map<string, Set<string>>();
  for (const r of records) (expectedByPayload.get(r.payload) ?? expectedByPayload.set(r.payload, new Set()).get(r.payload)!).add(r.expectedDigest);
  for (const [p, set] of expectedByPayload) if (set.size > 1) rejections.push(`Payload ${p} was checked against ${set.size} different expected outputs.`);

  const ok = records.filter((r) => r.status === "ok" && r.outputDigest === r.expectedDigest);
  const noReport = ok.filter((r) => r.billedMs === undefined || r.durationMs === undefined || r.maxMemoryMb === undefined);
  if (noReport.length) flags.push({ code: "no_report_line", detail: `${noReport.length} successful request(s) had no platform REPORT line; they count as missing data.` });
  const timed = ok.filter((r) => !noReport.includes(r));
  const errors = records.filter((r) => r.status === "error");
  const throttled = records.filter((r) => r.status === "throttled");
  if (errors.length) flags.push({ code: "errors", detail: `${errors.length} request(s) failed with a function or client error; kept in the counts, excluded from timings.` });
  if (throttled.length) flags.push({ code: "throttling", detail: `${throttled.length} request(s) were throttled; results may not reflect the planned concurrency of ${matrix.concurrency}.` });
  const intendedColdWarm = timed.filter((r) => r.intended === "cold" && observedKind(r) === "warm").length;
  if (intendedColdWarm) flags.push({ code: "intended_cold_observed_warm", detail: `${intendedColdWarm} request(s) meant as cold starts showed no initialization and are counted as warm.` });

  const cells: Cell[] = [];
  const comparisons: Comparison[] = [];
  const rounds = matrix.repeats.independentRounds;
  const memories = [...matrix.memoryMb].sort((a, b) => a - b);
  for (const memoryMb of memories) {
    for (const payload of matrix.payloads) {
      for (const start of ["warm", "cold"] as const) {
        const perRuntime: Partial<Record<Runtime, number[]>> = {};
        for (const runtime of RUNTIMES) {
          const all = records.filter((r) => r.memoryMb === memoryMb && r.payload === payload && r.runtime === runtime);
          const sample = timed.filter((r) => r.memoryMb === memoryMb && r.payload === payload && r.runtime === runtime && observedKind(r) === start);
          const planned = rounds * (start === "cold" ? matrix.repeats.coldStartsPerCell : matrix.repeats.warmRequestsPerCell);
          const intendedHere = all.filter((r) => r.intended === start);
          const cell: Cell = {
            memoryMb,
            payload,
            runtime,
            start,
            planned,
            failures: { error: intendedHere.filter((r) => r.status === "error").length, throttled: intendedHere.filter((r) => r.status === "throttled").length },
            billedMs: describe(sample.map((r) => r.billedMs!)),
            durationMs: describe(sample.map((r) => r.durationMs!)),
            initMs: start === "cold" ? describe(sample.map((r) => r.initMs!)) : null,
            clientMs: describe(sample.map((r) => r.clientMs)),
            maxMemoryMb: describe(sample.map((r) => r.maxMemoryMb!)),
          };
          cells.push(cell);
          perRuntime[runtime] = sample.map((r) => r.billedMs!);
          const where = `${runtime}, ${memoryMb} MB, ${payload}, ${start}`;
          if (start === "warm" && sample.length < planned) flags.push({ code: "missing_data", detail: `${where}: ${sample.length} of ${planned} planned warm samples.` });
          if (start === "cold" && planned > 0 && sample.length < Math.min(MIN_COLD_STARTS, planned)) flags.push({ code: "insufficient_cold_starts", detail: `${where}: ${sample.length} observed cold start(s), at least ${Math.min(MIN_COLD_STARTS, planned)} needed for a cold-start figure.` });
          if (cell.billedMs.outliers) flags.push({ code: "outliers", detail: `${where}: ${cell.billedMs.outliers} billed-duration outlier(s) beyond 3 IQR, kept in the figures.` });
        }
        const d = differenceInterval(perRuntime.go ?? [], perRuntime.py ?? []);
        const label = `${memoryMb} MB, ${payload}, ${start}`;
        let reading: string;
        if (!d) reading = `Not compared (${label}): each runtime needs at least 2 samples.`;
        else if (d.ci95[0] > 0) reading = `In this configuration (${label}), Python's mean billed duration was lower than Go's by ${round(d.diff, 3)} ms (95 % CI ${d.ci95[0]} to ${d.ci95[1]} ms).`;
        else if (d.ci95[1] < 0) reading = `In this configuration (${label}), Go's mean billed duration was lower than Python's by ${round(-d.diff, 3)} ms (95 % CI ${-d.ci95[1]} to ${-d.ci95[0]} ms).`;
        else reading = `No difference in mean billed duration was detected in this configuration (${label}): the 95 % CI of Go minus Python, ${d.ci95[0]} to ${d.ci95[1]} ms, includes 0.`;
        comparisons.push({ memoryMb, payload, start, metric: "billedMs", goMinusPyMs: d?.diff ?? null, ci95: d?.ci95 ?? null, reading });
      }
    }
  }

  // Cost: measured spend comes from billing lines; per-million figures are estimates from a dated price list.
  const pricing = input.pricing ? pricingInput.parse(input.pricing) : null;
  const estimates: Summary["cost"]["estimates"] = [];
  let basis: string | null = null;
  let note: string;
  if (!pricing) note = "No price list was given: no per-million estimate.";
  else if (pricing.region !== matrix.region || pricing.architecture !== matrix.architecture) note = `The price list is for ${pricing.region} ${pricing.architecture}, not the measured ${matrix.region} ${matrix.architecture}: no per-million estimate.`;
  else {
    basis = `Estimate, not a measurement: warm mean billed duration x memory x ${pricing.usdPerGbSecond} USD per GB-second + ${pricing.usdPerMillionRequests} USD per million requests (${pricing.source}, as of ${pricing.asOf}). Excludes free tier, logs, data transfer and taxes.`;
    note = "Per-million figures are estimates; measured spend is what the billing lines show for this experiment.";
    for (const c of cells) {
      if (c.start !== "warm" || c.billedMs.mean === null) continue;
      const perMillion = 1e6 * ((c.billedMs.mean / 1000) * (c.memoryMb / 1024) * pricing.usdPerGbSecond) + pricing.usdPerMillionRequests;
      estimates.push({ memoryMb: c.memoryMb, payload: c.payload, runtime: c.runtime, perMillionUsd: round(perMillion, 4) });
    }
  }

  const coldCount = timed.filter((r) => observedKind(r) === "cold").length;
  const plannedTotal = rounds * memories.length * matrix.payloads.length * RUNTIMES.length * (matrix.repeats.coldStartsPerCell + matrix.repeats.warmRequestsPerCell);
  const status = rejections.length ? "rejected" : "valid";
  return {
    analysisVersion: ANALYSIS_VERSION,
    rawDigest: rawDigest(records),
    experimentId: matrix.experimentId,
    status,
    rejections,
    configuration: { region: matrix.region, architecture: matrix.architecture, concurrency: matrix.concurrency, payloads: [...matrix.payloads], memoryMb: memories, excluded: matrix.excluded, runtimes: matrix.runtimes, build },
    counts: { records: records.length, ok: ok.length, error: errors.length, throttled: throttled.length, mismatch: mismatches.length, observedCold: coldCount, observedWarm: timed.length - coldCount, planned: plannedTotal },
    cells: status === "valid" ? cells : [],
    comparisons: status === "valid" ? comparisons : [],
    cost: { measured: input.measuredSpend ?? null, estimates: status === "valid" ? estimates : [], basis, note },
    flags,
    methodology: [
      `Runtimes ${matrix.runtimes.py} (Python) and ${matrix.runtimes.go} (Go), ${matrix.architecture}, ${matrix.region}, concurrency ${matrix.concurrency}, memory ${memories.join(", ")} MB, payloads ${matrix.payloads.join(", ")}.`,
      `${rounds} independent round(s); within a round every request runs as a Python/Go pair in a seeded order, pairs shuffled, so neither runtime runs as a separate batch.`,
      "Every response was compared with the expected fixture output before its timing was kept.",
      "Cold and warm are taken from the platform: a request whose REPORT line has an Init Duration is a cold start, every other one is warm.",
      "Billed duration, duration, init duration and max memory are Lambda's REPORT values; client latency is measured around the invoke call on linux-lab.",
      "Percentiles: linear interpolation (type 7). Mean: 95 % Student t interval. Percentiles: 95 % distribution-free interval. p95 needs 20 samples, p99 100. Outliers beyond 3 IQR are flagged and kept.",
      `Package sizes: Python ${build.packages.py.bytes} bytes, Go ${build.packages.go.bytes} bytes (${build.generator}, source ${build.sourceDigest.slice(0, 12)}).`,
    ],
    limitations: [
      "These figures hold only for the configurations listed; nothing here describes other memory sizes, regions, architectures, payloads, concurrency or runtime versions.",
      ...matrix.excluded.map((e) => `${e.memoryMb} MB was not measured: ${e.reason}`),
      "Client latency includes the AWS CLI and the network path from linux-lab, so it is not a property of the runtime alone.",
      "Cold starts were not forced; their number depends on how often Lambda created new execution environments.",
      ...(pricing ? [] : ["No cost-per-million estimate was made."]),
    ],
  };
}
