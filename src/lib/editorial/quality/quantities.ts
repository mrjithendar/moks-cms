/**
 * Quantities with units (KAN-164, D-377): the figures an infrastructure article states that a reader acts on (memory and
 * storage sizes, CPU, durations and retention, rates, ports, replica counts, percentages and percentage points, money
 * with its currency), read as typed values and normalised to a base unit with exact arithmetic, so that "8 GB" and
 * "8192 MB" are the same figure, "30 seconds" and "0.5 min" are too, and "5%" and "5 percentage points" are not.
 *
 * Pure and deterministic. Mirrored in seo-agent/app/quantities.py; both read seo-agent/tests/fixtures/quantities.json, so
 * a change to one side that the other does not make fails a test.
 *
 * Base units: bytes, nanoseconds, months (months and years, which have no fixed length in seconds), millicores, ops per
 * second, bytes per second, bits per second, percent, percentage points, the currency's unit, a port number and a count
 * of the named thing (replicas, nodes, …).
 *
 * KB, MB, GB, TB and PB are read both ways (1000 and 1024 steps) because writers and vendors use them for both; two SI
 * sizes are the same figure when either reading agrees ("8 GB" = "8192 MB" = "8000 MB"). An IEC size (KiB, MiB, GiB,
 * Kubernetes' Mi and Gi) has one reading. "8 GB" against "8 GiB" is ambiguous, never equal: a person checks which unit is
 * meant.
 */

export type QuantityFamily = string;
export type QuantityDimension = "memory" | "storage" | "cpu" | "duration" | "retention" | "rate" | "port" | "count" | "percentage" | "currency";
export type Quantity = {
  /** The text as written ("8 GB", "2h30m", "port 8080", "$1.2m"). */
  raw: string;
  /** The unit as written. */
  unit: string;
  /** What can be compared with what: bytes, duration, months, cpu, rate_ops, rate_bytes, rate_bits, port, percent, percentage_points, currency:USD, count:replica. */
  family: QuantityFamily;
  /** What a reviewer reads it as. */
  dimension: QuantityDimension;
  /** The value in the family's base unit, exact: "8000000000", "3/2". */
  base: string;
  /** For KB..PB (and their rates): the value read in 1024 steps. Null for every other unit. */
  binary: string | null;
  scale: "si" | "iec" | "exact";
  start: number;
  end: number;
};
export type QuantityComparison = "equal" | "different" | "ambiguous" | "incomparable";

// --- exact rationals ------------------------------------------------------------------------------------------------

type Q = { n: bigint; d: bigint };
const gcd = (a: bigint, b: bigint): bigint => {
  a = a < 0n ? -a : a;
  while (b) [a, b] = [b, a % b];
  return a || 1n;
};
const reduce = ({ n, d }: Q): Q => {
  const g = gcd(n, d);
  return { n: n / g, d: d / g };
};
const fromDecimal = (s: string): Q => {
  const clean = s.replace(/,/g, "");
  const [int, frac = ""] = clean.split(".");
  return reduce({ n: BigInt(`${int}${frac}` || "0"), d: 10n ** BigInt(frac.length) });
};
const times = (a: Q, k: bigint): Q => reduce({ n: a.n * k, d: a.d });
const plus = (a: Q, b: Q): Q => reduce({ n: a.n * b.d + b.n * a.d, d: a.d * b.d });
const show = ({ n, d }: Q) => (d === 1n ? n.toString() : `${n}/${d}`);

// --- the unit table --------------------------------------------------------------------------------------------------

type Unit = { family: string; factor: bigint; binary?: bigint; scale: "si" | "iec" | "exact"; dim?: QuantityDimension };
const K = 1000n;
const KI = 1024n;
const NS = { ns: 1n, us: 1000n, ms: 1000000n, s: 1000000000n, min: 60000000000n, h: 3600000000000n, d: 86400000000000n, w: 604800000000000n };

const UNITS: Record<string, Unit> = {};
const add = (names: string[], u: Unit) => {
  for (const n of names) UNITS[n] = u;
};
// rates first in the pattern (longest first), so "GB/s" is a rate, not a size
add(["rps", "req/s", "requests/s", "requests per second", "qps", "tps", "ops/s", "operations per second"], { family: "rate_ops", factor: 1n, scale: "exact", dim: "rate" });
const SI_BYTES: [string[], number][] = [
  [["kb", "kilobyte", "kilobytes"], 1],
  [["mb", "megabyte", "megabytes"], 2],
  [["gb", "gigabyte", "gigabytes"], 3],
  [["tb", "terabyte", "terabytes"], 4],
  [["pb", "petabyte", "petabytes"], 5],
];
for (const [names, p] of SI_BYTES) {
  add(names, { family: "bytes", factor: K ** BigInt(p), binary: KI ** BigInt(p), scale: "si" });
  add([`${names[0]}/s`], { family: "rate_bytes", factor: K ** BigInt(p), binary: KI ** BigInt(p), scale: "si", dim: "rate" });
}
const IEC: [string, number][] = [["ki", 1], ["mi", 2], ["gi", 3], ["ti", 4], ["pi", 5]];
for (const [p, e] of IEC) {
  add([`${p}b`, p], { family: "bytes", factor: KI ** BigInt(e), scale: "iec" });
  add([`${p}b/s`], { family: "rate_bytes", factor: KI ** BigInt(e), scale: "iec", dim: "rate" });
}
add(["b", "byte", "bytes"], { family: "bytes", factor: 1n, scale: "exact" });
add(["kbps", "kbit/s"], { family: "rate_bits", factor: K, scale: "exact", dim: "rate" });
add(["mbps", "mbit/s"], { family: "rate_bits", factor: K ** 2n, scale: "exact", dim: "rate" });
add(["gbps", "gbit/s"], { family: "rate_bits", factor: K ** 3n, scale: "exact", dim: "rate" });
add(["tbps", "tbit/s"], { family: "rate_bits", factor: K ** 4n, scale: "exact", dim: "rate" });
add(["vcpu", "vcpus", "cpu", "cpus", "core", "cores"], { family: "cpu", factor: 1000n, scale: "exact", dim: "cpu" });
add(["m", "millicore", "millicores", "millicpu"], { family: "cpu", factor: 1n, scale: "exact", dim: "cpu" });
add(["ns", "nanosecond", "nanoseconds"], { family: "duration", factor: NS.ns, scale: "exact" });
add(["µs", "μs", "microsecond", "microseconds"], { family: "duration", factor: NS.us, scale: "exact" });
add(["ms", "millisecond", "milliseconds"], { family: "duration", factor: NS.ms, scale: "exact" });
add(["s", "sec", "secs", "second", "seconds"], { family: "duration", factor: NS.s, scale: "exact" });
add(["min", "mins", "minute", "minutes"], { family: "duration", factor: NS.min, scale: "exact" });
add(["h", "hr", "hrs", "hour", "hours"], { family: "duration", factor: NS.h, scale: "exact" });
add(["d", "day", "days"], { family: "duration", factor: NS.d, scale: "exact" });
add(["wk", "wks", "week", "weeks"], { family: "duration", factor: NS.w, scale: "exact" });
add(["month", "months"], { family: "months", factor: 1n, scale: "exact" });
add(["yr", "yrs", "year", "years"], { family: "months", factor: 12n, scale: "exact" });
add(["%", "percent", "per cent"], { family: "percent", factor: 1n, scale: "exact", dim: "percentage" });
add(["percentage points", "percentage point", "pp"], { family: "percentage_points", factor: 1n, scale: "exact", dim: "percentage" });
for (const [code, names] of [["USD", ["usd", "dollar", "dollars"]], ["EUR", ["eur", "euro", "euros"]], ["GBP", ["gbp"]], ["INR", ["inr", "rupee", "rupees"]]] as const) {
  add([...names], { family: `currency:${code}`, factor: 1n, scale: "exact", dim: "currency" });
}
for (const [one, many] of [["replica", "replicas"], ["node", "nodes"], ["pod", "pods"], ["instance", "instances"], ["shard", "shards"], ["partition", "partitions"], ["broker", "brokers"], ["retry", "retries"], ["attempt", "attempts"], ["connection", "connections"]] as const) {
  add([one, many], { family: `count:${one}`, factor: 1n, scale: "exact", dim: "count" });
}

/** HTTP status codes: "502s" written straight after the number is a plural of codes, not 502 seconds (300 is left out:
 * "300s" is more often a timeout). */
const HTTP_STATUS = /^(?:10[0-3]|20[0-8]|226|30[1-8]|4(?:0\d|1[0-8]|2[1-9]|31|51)|5(?:0\d|1[01]|2[0-7]))$/;

/** Units that are read only when written straight after the number ("2h", "7d", "500m"): with a space they are too often a word. */
const ATTACHED = new Set(["h", "d", "m"]);
const SYMBOL: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP", "₹": "INR" };
const MONEY_SCALE: Record<string, bigint> = { k: K, thousand: K, m: K ** 2n, million: K ** 2n, bn: K ** 3n, billion: K ** 3n };

// Shared with quantities.py: keep the pattern text identical.
const NUM = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const UNIT_ALT = Object.keys(UNITS)
  .sort((a, b) => b.length - a.length || (a < b ? -1 : 1))
  .map(esc)
  .join("|");
const PATTERNS = {
  compound: new RegExp(String.raw`(?<![\w.])(\d+)\s?(hours|hour|hrs|hr|h)\s?(?:and\s)?(\d+)\s?(minutes|minute|mins|min|m)(?!\w)`, "gi"),
  money: new RegExp(String.raw`([$€£₹])\s?(${NUM})(?:\s?(thousand|million|billion|bn|k|m)(?!\w))?(?:\s?(usd|eur|gbp|inr)(?!\w))?`, "gi"),
  port: new RegExp(String.raw`(?<![\w.])(?:ports?|tcp|udp)\s+(\d{1,5})(?!\w|[.,]\d)`, "gi"),
  generic: new RegExp(String.raw`(?<![\w.,])(${NUM})(\s?)(${UNIT_ALT})(?!\w)`, "gi"),
};
const MEMORY_CTX = /\b(memory|ram|heap|mem|cache|caches|buffer|buffers|swap)\b/i;
const RETENTION_CTX = /\b(retain|retains|retained|retaining|retention|keep|keeps|kept|ttl|expire|expires|expired|expiry|expiration|purge|purges|purged|deleted after|held for)\b/i;
const CPU_CTX = /\b(cpu|cpus|vcpu|vcpus|cores?|millicores?)\b/i;

function dimensionOf(u: Unit, text: string): QuantityDimension {
  if (u.dim) return u.dim;
  if (u.family === "bytes") return MEMORY_CTX.test(text) ? "memory" : "storage";
  if (u.family === "duration" || u.family === "months") return RETENTION_CTX.test(text) ? "retention" : "duration";
  return "count";
}

/** Every quantity a text states, in reading order. */
export function quantitiesOf(text: string): Quantity[] {
  const src = text || "";
  const out: Quantity[] = [];
  const taken: [number, number][] = [];
  const free = (s: number, e: number) => taken.every(([a, b]) => e <= a || s >= b);
  const push = (q: Omit<Quantity, "binary"> & { binary?: string | null }) => {
    if (!free(q.start, q.end)) return;
    taken.push([q.start, q.end]);
    out.push({ binary: null, ...q });
  };
  for (const m of src.matchAll(PATTERNS.compound)) {
    const base = plus(times(fromDecimal(m[1]!), NS.h), times(fromDecimal(m[3]!), NS.min));
    push({ raw: m[0], unit: `${m[2]} ${m[4]}`, family: "duration", dimension: RETENTION_CTX.test(src) ? "retention" : "duration", base: show(base), scale: "exact", start: m.index!, end: m.index! + m[0].length });
  }
  for (const m of src.matchAll(PATTERNS.money)) {
    const code = m[4] ? m[4].toUpperCase() : SYMBOL[m[1]!]!;
    const scale = m[3] ? MONEY_SCALE[m[3].toLowerCase()]! : 1n;
    push({ raw: m[0], unit: m[1]!, family: `currency:${code}`, dimension: "currency", base: show(times(fromDecimal(m[2]!), scale)), scale: "exact", start: m.index!, end: m.index! + m[0].length });
  }
  for (const m of src.matchAll(PATTERNS.port)) {
    const n = Number(m[1]);
    if (n < 1 || n > 65535) continue;
    push({ raw: m[0], unit: "port", family: "port", dimension: "port", base: String(n), scale: "exact", start: m.index!, end: m.index! + m[0].length });
  }
  for (const m of src.matchAll(PATTERNS.generic)) {
    const [raw, num, space, unit] = [m[0], m[1]!, m[2]!, m[3]!];
    const key = unit.toLowerCase();
    const u = UNITS[key];
    if (!u) continue;
    if (ATTACHED.has(key) && space) continue;
    if (key === "b" && unit !== "B") continue; // "b" alone is bits, or a word
    if (/^[kmgtp]i$/.test(key) && unit !== `${key[0]!.toUpperCase()}i`) continue; // Kubernetes' Mi, Gi: case matters
    if (/^[KMGTP]b$/.test(unit)) continue; // Mb, Gb: megabits, not bytes; not read rather than read wrong
    if (key === "m" && !CPU_CTX.test(src)) continue; // 500m is millicores only where the sentence is about CPU
    if (key === "s" && /^(1[89]|20)\d\d$/.test(num)) continue; // "the 1990s"
    if (key === "s" && !space && HTTP_STATUS.test(num) && !/[=:]$/.test(src.slice(0, m.index))) continue; // "returned 502s"; "--timeout=300s" stays
    const value = fromDecimal(num);
    push({
      raw,
      unit,
      family: u.family,
      dimension: dimensionOf(u, src),
      base: show(times(value, u.factor)),
      binary: u.binary ? show(times(value, u.binary)) : null,
      scale: u.scale,
      start: m.index!,
      end: m.index! + raw.length,
    });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Whether two quantities state the same figure. */
export function compareQuantities(a: Quantity, b: Quantity): QuantityComparison {
  if (a.family !== b.family) return "incomparable";
  if (a.base === b.base) return "equal";
  if (a.scale === "si" && b.scale === "si" && a.binary === b.binary) return "equal";
  if (a.scale === "si" && b.scale === "iec" && a.binary === b.base) return "ambiguous";
  if (a.scale === "iec" && b.scale === "si" && a.base === b.binary) return "ambiguous";
  return "different";
}

/** The text with every quantity blanked out (what is left holds the plain numbers: versions, years, counts). */
export function stripQuantities(text: string, qs: Quantity[] = quantitiesOf(text)): string {
  let out = text || "";
  for (const q of [...qs].sort((a, b) => b.start - a.start)) out = `${out.slice(0, q.start)} ${out.slice(q.end)}`;
  return out;
}

export type QuantityMatch = {
  /** Every quantity of the claim has an equal one in the evidence. */
  ok: boolean;
  /** Claim quantities the evidence does not state. */
  missing: Quantity[];
  /** Claim quantities the evidence states with another value in the same family (and states no equal one). */
  conflicts: { claim: Quantity; evidence: Quantity }[];
  /** Claim quantities the evidence states only in the other byte scale (GB against GiB). */
  ambiguous: { claim: Quantity; evidence: Quantity }[];
};

/** How the quantities of a claim fare against an evidence text. */
export function matchQuantities(claim: Quantity[], evidence: Quantity[]): QuantityMatch {
  const out: QuantityMatch = { ok: true, missing: [], conflicts: [], ambiguous: [] };
  for (const c of claim) {
    const results = evidence.map((e) => [e, compareQuantities(c, e)] as const);
    if (results.some(([, r]) => r === "equal")) continue;
    out.ok = false;
    out.missing.push(c);
    const amb = results.find(([, r]) => r === "ambiguous");
    if (amb) {
      out.ambiguous.push({ claim: c, evidence: amb[0] });
      continue;
    }
    const diff = results.find(([, r]) => r === "different");
    if (diff) out.conflicts.push({ claim: c, evidence: diff[0] });
  }
  return out;
}

/**
 * A sentence that tells the reader what to set ("Set the limit to 512 MiB", "Run 3 replicas") gives an instruction, not
 * a fact: its quantities alone do not make it a claim. Shared with quantities.py (IMPERATIVE).
 */
export const IMPERATIVE =
  /^\s*(?:(?:then|first|next|now|finally),?\s+)?(set|use|run|create|give|allocate|configure|add|open|increase|decrease|reduce|raise|lower|choose|pick|start|keep|make|limit|request|assign|change|update|scale|provision|reserve|expose|map|specify|enter|type|wait|leave)\b/i;

/** Whether a sentence states a quantity as a fact (an instruction to set one is not a claim). */
export const quantityClaim = (sentence: string) => quantitiesOf(sentence).length > 0 && !IMPERATIVE.test(sentence);
