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

import { PRODUCTS } from "../intent";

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
  /** What the figure is a figure of, read from its own part of the sentence (KAN-164 association). */
  context?: QuantityContext;
};
/**
 * What a figure belongs to (KAN-164): the facets its part of the sentence names (memory or storage, client or server,
 * request or limit, read or write, an environment, a version, a percentile, a period, a minimum or maximum, an old or
 * new value) and its subject words (the database, the worker node, the API's timeout). Two figures can only support or
 * contradict each other when they are figures of the same thing.
 */
export type QuantityFacet =
  | "resource"
  | "side"
  | "flow"
  | "traffic"
  | "allocation"
  | "operation"
  | "environment"
  | "bound"
  | "statistic"
  | "period"
  | "version"
  | "change"
  | "component"
  | "role"
  | "scope"
  | "metric";
/**
 * names: the products and other named things its part of the sentence states ("Redis", "PostgreSQL"), lower-case.
 * nouns: the words of the noun phrases its part opens with a determiner ("the cache", "each node"), stemmed.
 */
export type QuantityContext = { facets: Partial<Record<QuantityFacet, string[]>>; subject: string[]; names?: string[]; nouns?: string[]; topic?: string[] };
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
  generic: new RegExp(String.raw`(?<![\w.,])(${NUM})(\s?|-)(${UNIT_ALT})(?!\w)`, "gi"),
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
  out.sort((a, b) => a.start - b.start);
  placeQuantities(src, out);
  return out;
}

// --- association (KAN-164): what each figure is a figure of ------------------------------------------------------------

// Shared with quantities.py: keep the word lists and patterns identical.
/** What a figure can be before or after: "before the migration", "after the upgrade". */
const EVENTS = "(?:update|upgrade|migration|change|release|rollout|fix|patch|switch|cutover|deploy|deployment|refactor|rewrite|move|outage|incident)s?";
const FACET_WORDS: [QuantityFacet, string, string][] = [
  // Read first: "per server" is one server's share, "read replicas" a role, "failed requests" a metric.
  [
    "scope",
    "unit",
    "(?:each|every)(?=\\s?[a-z])|per[- ](?:node|nodes|pod|pods|instance|instances|host|hosts|replica|replicas|broker|brokers|machine|machines|vm|vms|worker|workers|server|servers|container|containers|core|cores|cpu|cpus|user|users|tenant|tenants|request)",
  ],
  ["scope", "total", "total|in total|combined|overall|aggregate|altogether|cluster-wide|across the cluster|whole cluster|entire cluster"],
  ["role", "primary", "primary|primaries|master|masters|leader|leaders|writer node|write node"],
  ["role", "replica", "read replica|read replicas|replica|replicas|secondary|secondaries|follower|followers|standby|standbys|reader node|read node"],
  ["metric", "latency", "latency|latencies|response time|response times|round-trip time|round-trip times|rtt"],
  ["metric", "errors", "error rate|error rates|errors|error|failure rate|failure rates|failed requests|5xx|5xx errors"],
  ["metric", "throughput", "throughput|rps|qps|tps"],
  ["metric", "availability", "availability|uptime"],
  ["resource", "memory", "memory|ram|heap|mem|buffer|buffers|swap"],
  ["resource", "storage", "storage|disk|disks|volume|volumes|ssd|ssds|hdd|hdds|pvc|pvcs|filesystem|filesystems"],
  ["resource", "cpu", "cpu|cpus|vcpu|vcpus|core|cores"],
  ["resource", "network", "bandwidth|network|networks"],
  ["side", "client", "client|clients|client-side"],
  ["side", "server", "server|servers|server-side"],
  ["flow", "source", "source|sources|src|origin"],
  ["flow", "destination", "destination|destinations|dest|sink"],
  ["traffic", "ingress", "ingress|inbound|incoming"],
  ["traffic", "egress", "egress|outbound|outgoing"],
  ["allocation", "request", "requested|requests?(?!\\s+(?:size|sizes|body|bodies|payload|payloads|header|headers))"],
  ["allocation", "limit", "limit|limits|limited"],
  ["operation", "read", "read|reads|reading"],
  ["operation", "write", "write|writes|writing|written"],
  ["operation", "upload", "upload|uploads|uploading|uploaded"],
  ["operation", "download", "download|downloads|downloading|downloaded"],
  ["environment", "production", "production|prod"],
  ["environment", "staging", "staging"],
  ["environment", "development", "development|dev"],
  ["bound", "minimum", "minimum|min|at least|no less than|no fewer than|lower bound|floor"],
  ["bound", "maximum", "maximum|max|at most|up to|no more than|upper bound|ceiling"],
  ["statistic", "average", "average|avg|mean"],
  ["statistic", "median", "median"],
  ["statistic", "peak", "peak"],
  ["period", "second", "per second|per sec|/sec|/second"],
  ["period", "minute", "per minute|per min|a minute|/min|/minute"],
  ["period", "hour", "per hour|an hour|hourly|/hr|/hour"],
  ["period", "day", "per day|a day|daily|/day"],
  ["period", "week", "per week|a week|weekly|/week|/wk"],
  ["period", "month", "per month|a month|monthly|/month|/mo"],
  ["period", "year", "per year|a year|yearly|annually|annual|/year|/yr"],
  ["change", "previous", `previously|formerly|used to|no longer|originally|initially|(?:before|prior to) (?:the |a |an |this |that |our |its )?(?:v?\\d+(?:\\.\\d+)*)?\\s*${EVENTS}`],
  ["change", "current", `now|currently|today|(?:after|since) (?:the |a |an |this |that |our |its )?(?:v?\\d+(?:\\.\\d+)*)?\\s*${EVENTS}`],
  ["component", "api", "api|apis|api gateway|api gateways"],
  ["component", "worker", "worker|workers|background worker|background workers|background job|background jobs"],
  // a word that names some component without saying which: against a named one it is unclear, never a mismatch
  ["component", "service", "service|services|application|applications|app|apps|system|systems|backend|backends"],
];
/** Facets that only make sense for some families: a Kubernetes request or limit is one of memory or CPU. */
const FACET_FAMILIES: Partial<Record<QuantityFacet, RegExp>> = { allocation: /^(?:bytes|cpu)$/ };
const FACET_RE = FACET_WORDS.map(([facet, value, alt]) => [facet, value, new RegExp(String.raw`(?<![\w-])(?:${alt})(?![\w-])`, "gi")] as const);
const PERCENTILE = /(?<![\w-])p(\d{2,3}(?:\.\d+)?)(?![\w-])|(?<![\w.-])(\d{1,2}(?:\.\d+)?)(?:st|nd|rd|th)\s+percentile/gi;
const VERSION_RE = /(?<![\w.-])v(\d+(?:\.\d+)+)(?![\w-]|\.\d)|(?<![\w-])version\s+v?(\d+(?:\.\d+)*)(?![\w-]|\.\d)|(?<![\w.-])(\d+\.\d+(?:\.\d+)*)(?![\w-]|\.\d)/gi;
/** Where one figure's words end and the next one's start: a clause break first, else a comparison word. */
const BOUNDARIES = [/[,;]|(?<![\w-])(?:and|but|while|whereas)(?![\w-])/gi, /[()]|(?<![\w-])(?:or|vs|versus|than|to)(?![\w-])/gi];
const SENTENCE_END = /(?<=[.!?])\s+|\n+/g;
const WORD = /[a-z0-9][a-z0-9-]*/g;
/** Words that say nothing about what a figure is of (articles, verbs of having and needing, hedges). */
const GENERIC = new Set(
  ("the and for with from into onto over under per are was were been being has have had does did can could should would will may might must shall not its this that these those there their them they our you your his her each every all any some both either about around approximately roughly nearly almost only just also than then when while which what who how more most less least much many few fewer total default defaults value values size sizes amount number numbers count use uses used using need needs needed require requires required take takes took taken run runs ran running give gives gave given get gets got set sets configured configure allow allows allowed support supports supported make makes made reach reaches reached hold holds held provide provides provided offer offers offered come comes recommended recommend recommends typically usually often generally between respectively same").split(" "),
);
const stem = (w: string) => w.replace(/(ing|ed|es|s)$/, "");

// New facets go last: the order decides which facet a reviewer is told about first.
export const QUANTITY_FACETS: readonly QuantityFacet[] = [
  "resource",
  "side",
  "flow",
  "traffic",
  "allocation",
  "operation",
  "environment",
  "bound",
  "statistic",
  "period",
  "version",
  "change",
  "component",
  "role",
  "scope",
  "metric",
];
/** Facets where one side naming a value and the other naming none leaves a person to decide (production against "the database"). */
const SPECIFIC: readonly QuantityFacet[] = ["environment", "role"];
/** Values that name a facet without saying which one: against a named value they are unclear, never a mismatch. */
const VAGUE: Partial<Record<QuantityFacet, string>> = { component: "service" };
/** A figure stated in the past tense ("was 300 seconds"): an old value where the same passage gives a current one. */
const PAST = /(?<![\w-])(?:was|were|had been)(?![\w-])/i;

function facetsOf(text: string, family: string): { facets: Partial<Record<QuantityFacet, string[]>>; rest: string } {
  const facets: Partial<Record<QuantityFacet, Set<string>>> = {};
  const put = (f: QuantityFacet, v: string) => (facets[f] ??= new Set()).add(v);
  let rest = text;
  const blank = (re: RegExp, on: (m: RegExpMatchArray) => void) => {
    rest = rest.replace(re, (...args) => {
      const m = args as unknown as RegExpMatchArray;
      on(m);
      return " ".repeat(String(args[0]).length);
    });
  };
  blank(VERSION_RE, (m) => put("version", (m[1] ?? m[2] ?? m[3])!));
  blank(PERCENTILE, (m) => put("statistic", `p${m[1] ?? m[2]}`));
  for (const [facet, value, re] of FACET_RE) {
    const only = FACET_FAMILIES[facet];
    blank(re, () => {
      if (!only || only.test(family)) put(facet, value);
    });
  }
  const out: Partial<Record<QuantityFacet, string[]>> = {};
  for (const f of QUANTITY_FACETS) if (facets[f]) out[f] = [...facets[f]!].sort();
  return { facets: out, rest };
}

/**
 * The named things of a part (KAN-164): products and platforms (the shared PRODUCTS list), and words written as names
 * (a capital inside the word or after the sentence's first word: "PostgreSQL", "the Billing service", "S3").
 */
function namesOf(rest: string, sentenceStart: boolean): string[] {
  const out = new Set<string>();
  let first = sentenceStart;
  for (const m of rest.matchAll(/[A-Za-z][A-Za-z0-9+-]*/g)) {
    const w = m[0];
    const lower = w.toLowerCase();
    const initial = first;
    first = false;
    if (GENERIC.has(lower) || lower.length < 2) continue;
    const named = PRODUCTS.has(lower) || /[A-Z0-9]/.test(w.slice(1)) || (!initial && /^[A-Z]/.test(w));
    if (named) out.add(lower);
  }
  return [...out].sort();
}

const DETERMINER = /(?<![\w-])(?:the|a|an|our|your|its|their|this|that|these|those|each|every|my)\s+/gi;
/** Where a noun phrase ends: a verb of being or a preposition (the GENERIC words end it too, and a word ending -ed or -ing). */
const PHRASE_END = new Set("is be am it of in on at by to as or if so no".split(" "));

/** The words of the noun phrases a part opens with a determiner: "the cache" in "the cache uses 8 GB" (KAN-164). */
function nounsOf(rest: string): string[] {
  const out = new Set<string>();
  for (const m of rest.matchAll(DETERMINER)) {
    const after = rest.slice(m.index! + m[0].length);
    for (const [w] of after.matchAll(/[^\s]+/g)) {
      const word = w.toLowerCase().replace(/['’]s$/, "").replace(/[^a-z0-9-]/g, "");
      if (!word || PHRASE_END.has(word) || GENERIC.has(word) || (word.length > 4 && /(?:ed|ing)$/.test(word))) break;
      if (word.length >= 3 && /[a-z]/.test(word)) out.add(stem(word));
      if (/[.,;:!?()]$/.test(w)) break;
    }
  }
  return [...out].sort();
}

function subjectOf(rest: string): string[] {
  const out = new Set<string>();
  for (const [w] of rest.toLowerCase().matchAll(WORD)) {
    if (w.length < 3 || !/[a-z]/.test(w) || GENERIC.has(w)) continue;
    const s = stem(w);
    if (s.length >= 3 && !GENERIC.has(s)) out.add(s);
  }
  return [...out].sort();
}

/**
 * Gives each quantity of a text its context: the sentence is cut between consecutive figures at the last clause boundary
 * (a comma, "and", "but", "while", "than", "to"…), so "The database requires 16 GB of memory and 8 GB of storage" reads
 * as 16 GB of memory and 8 GB of storage, both of the database. A part that names no subject takes its neighbour's
 * (the database above); one that names no environment, version or resource takes the sentence's when only one is named
 * ("8 GB of memory in production and 16 GB in staging": both of memory).
 */
function placeQuantities(src: string, qs: Quantity[]): void {
  if (!qs.length) return;
  let blanked = src;
  for (const q of qs) blanked = blanked.slice(0, q.start) + " ".repeat(q.end - q.start) + blanked.slice(q.end);
  const sentences: [number, number][] = [];
  let from = 0;
  for (const m of src.matchAll(SENTENCE_END)) {
    sentences.push([from, m.index!]);
    from = m.index! + m[0].length;
  }
  sentences.push([from, src.length]);
  const placed: { q: Quantity; sentence: number; past: boolean; facets: Partial<Record<QuantityFacet, string[]>>; subject: string[]; names: string[]; nouns: string[]; topic: string[] }[] = [];
  for (const [n, [s0, s1]] of sentences.entries()) {
    const inside = qs.filter((q) => q.start >= s0 && q.end <= s1);
    if (!inside.length) continue;
    const cuts: [number, number][] = [];
    for (let i = 0; i + 1 < inside.length; i++) {
      const a = inside[i]!.end;
      const between = blanked.slice(a, inside[i + 1]!.start);
      let last: RegExpMatchArray | null = null;
      for (const re of BOUNDARIES) {
        for (const m of between.matchAll(re)) last = m;
        if (last) break;
      }
      cuts.push(last ? [a + last.index!, a + last.index! + last[0].length] : [inside[i + 1]!.start, inside[i + 1]!.start]);
    }
    // a semicolon ends a clause: "throughput improved 3x; p99 40 ms" gives 40 ms nothing of the throughput
    const lead = blanked.slice(s0, inside[0]!.start).lastIndexOf(";");
    const tail = blanked.slice(inside[inside.length - 1]!.end, s1).indexOf(";");
    const [p0, p1] = [lead < 0 ? s0 : s0 + lead + 1, tail < 0 ? s1 : inside[inside.length - 1]!.end + tail];
    // the words before the clause's first figure ("Backups are kept for") are about every figure in it
    const topic = subjectOf(facetsOf(blanked.slice(p0, inside[0]!.start), inside[0]!.family).rest);
    const parts = inside.map((q, i) => {
      const start = i === 0 ? p0 : cuts[i - 1]![1];
      const end = i === inside.length - 1 ? p1 : cuts[i]![0];
      const { facets, rest } = facetsOf(blanked.slice(start, end), q.family);
      return { q, start, facets, subject: subjectOf(rest), names: namesOf(rest, start === s0), nouns: nounsOf(rest), past: PAST.test(blanked.slice(start, end)) };
    });
    // "from 30 seconds to 60 seconds": the first is the old value, the second the new one
    for (let i = 0; i + 1 < inside.length; i++) {
      const [a, b] = [parts[i]!, parts[i + 1]!];
      if (a.q.family !== b.q.family) continue;
      if (/(?<![\w-])from\s*$/i.test(src.slice(a.start, a.q.start)) && /(?<![\w-])to\s*$/i.test(src.slice(a.q.end, b.q.start))) {
        a.facets.change = ["previous"];
        b.facets.change = ["current"];
      }
    }
    for (const f of ["environment", "version", "resource"] as const) {
      const named = new Set(parts.flatMap((p) => p.facets[f] ?? []));
      if (named.size === 1) for (const p of parts) p.facets[f] ??= [...named];
    }
    parts.forEach((p, i) => {
      if (p.names.length) return;
      const near = [...parts.slice(0, i).reverse(), ...parts.slice(i + 1)].find((x) => x.names.length);
      if (near) p.names = near.names;
    });
    parts.forEach((p, i) => {
      if (p.subject.length) return;
      const near = [...parts.slice(0, i).reverse(), ...parts.slice(i + 1)].find((x) => x.subject.length);
      if (near) p.subject = near.subject;
    });
    for (const p of parts) placed.push({ q: p.q, sentence: n, past: p.past, facets: p.facets, subject: p.subject, names: p.names, nouns: p.nouns, topic });
  }
  // "The TTL was 300 seconds; it is now 600": a figure in the past tense is the old value where a figure of the same
  // thing in the same or the next sentence is the current one. Alone, "was" says nothing about what holds now.
  for (const p of placed) {
    if (!p.past || p.facets.change) continue;
    const now = placed.some(
      (o) =>
        o !== p &&
        o.q.family === p.q.family &&
        Math.abs(o.sentence - p.sentence) <= 1 &&
        o.facets.change?.includes("current") &&
        (!o.subject.length || !p.subject.length || o.subject.some((w) => p.subject.includes(w))),
    );
    if (now) p.facets.change = ["previous"];
  }
  {
    for (const p of placed) {
      p.q.context = { facets: p.facets, subject: p.subject, ...(p.names.length ? { names: p.names } : {}), ...(p.nouns.length ? { nouns: p.nouns } : {}), ...(p.topic.length ? { topic: p.topic } : {}) };
      // the dimension a reviewer reads follows the figure's own words: "16 GB of memory and 8 GB of storage"
      const own = p.facets.resource ?? [];
      if (p.q.family === "bytes" && own.length === 1 && (own[0] === "memory" || own[0] === "storage")) p.q.dimension = own[0];
    }
  }
}

type Relation = {
  kind: "aligned" | "unclear" | "mismatch";
  facet: QuantityFacet | "subject" | null;
  closeness: number;
  subject: "shared" | "disjoint" | "none";
  /** The subject, a named thing, a noun or a facet both name alike ties the two to one thing. */
  anchored?: boolean;
};
const EMPTY: QuantityContext = { facets: {}, subject: [] };

/**
 * How the context of an evidence figure relates to a claim figure's: a mismatch when both name a facet with no value in
 * common (memory against storage, client against server, production against staging, an old value against the current
 * one); unclear when the evidence names more for a facet than the claim (a timeout "between the client and the server").
 * Closeness counts the facets both name alike or both leave out, plus how much of the subject they share: the closest
 * figure is the one the claim is about. Subjects with no word in common are reported, not judged here: matchQuantities
 * treats them as a mismatch only where the evidence ties another figure to the claim's subject.
 */
function relate(c: QuantityContext, e: QuantityContext): Relation {
  // "Redis uses 8 GB" against "Postgres uses 8 GB": figures of two named things
  if (c.names?.length && e.names?.length && !e.names.some((n) => c.names!.includes(n))) return { kind: "mismatch", facet: "subject", closeness: 0, subject: "disjoint" };
  let closeness = 0;
  let unclear: QuantityFacet | "subject" | null = null;
  for (const f of QUANTITY_FACETS) {
    const a = c.facets[f];
    const b = e.facets[f];
    if (f === "change" && b?.includes("previous") && !a?.includes("previous")) return { kind: "mismatch", facet: f, closeness: 0, subject: "none" };
    if (!a && !b) {
      closeness += 1;
      continue;
    }
    if (!a || !b) {
      // "the production database" against "the database": the evidence may be of another environment or role
      if (a && !unclear && SPECIFIC.includes(f)) unclear = f;
      continue;
    }
    if (!b.some((v) => a.includes(v))) {
      const vague = VAGUE[f];
      if (vague && (a.includes(vague) || b.includes(vague))) {
        unclear ??= f;
        continue;
      }
      return { kind: "mismatch", facet: f, closeness: 0, subject: "none" };
    }
    closeness += 1;
    if (!unclear && b.some((v) => !a.includes(v))) unclear = f;
  }
  // "the cache" against "the database": maybe another thing, maybe the same in other words; a person decides
  if (!unclear && c.nouns?.length && e.nouns?.length && !e.nouns.some((n) => c.nouns!.includes(n))) unclear = "subject";
  let subject: Relation["subject"] = "none";
  if (c.subject.length && e.subject.length) {
    const shared = e.subject.filter((w) => c.subject.includes(w)).length;
    subject = shared ? "shared" : "disjoint";
    closeness += shared / (c.subject.length + e.subject.length - shared);
  } else if (!c.subject.length && !e.subject.length) closeness += 1;
  const anchored =
    subject === "shared" ||
    (e.names ?? []).some((n) => (c.names ?? []).includes(n)) ||
    (e.nouns ?? []).some((n) => (c.nouns ?? []).includes(n)) ||
    QUANTITY_FACETS.some((f) => c.facets[f] && e.facets[f]);
  return { kind: unclear ? "unclear" : "aligned", facet: unclear, closeness, subject, anchored };
}

/** The facet (or the subject) that tells two evidence figures apart where the claim names neither. */
function distinguishing(c: QuantityContext, x: QuantityContext, y: QuantityContext): QuantityFacet | "subject" | null {
  for (const f of QUANTITY_FACETS) {
    if (c.facets[f]) continue;
    const a = x.facets[f]?.join(",") ?? "";
    const b = y.facets[f]?.join(",") ?? "";
    if (a !== b) return f;
  }
  if (!c.subject.length && x.subject.join(",") !== y.subject.join(",")) return "subject";
  return null;
}

/** What a context says a figure is of, for a reviewer: "memory", "the client", "production". */
export function contextWords(q: Quantity, facet: QuantityFacet | "subject"): string {
  const ctx = q.context ?? EMPTY;
  if (facet === "subject") return ctx.subject.length ? ctx.subject.join(" ") : "something not named";
  const v = ctx.facets[facet];
  if (!v) return `no ${facet} named`;
  return v.join(" and ");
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

const PLAIN_NUM = new RegExp(String.raw`(?<![\w.,])(${NUM})`, "g");

/**
 * Whether `text` writes `q`'s number outside every quantity read in it ("renewal on day 60", "the 60th day" for
 * "60 days"): the figure may be there in a form not read as a quantity, so another value of its family in the text is
 * no proof that the text contradicts it, only reason for a person to look (KAN-175 follow-up). Mirrors unread_figure
 * in quantities.py.
 */
export function unreadFigure(q: Quantity, text: string, qs: Quantity[] = quantitiesOf(text)): boolean {
  const m = q.raw.match(new RegExp(NUM));
  if (!m) return false;
  const want = show(fromDecimal(m[0]));
  for (const n of stripQuantities(text, qs).matchAll(PLAIN_NUM)) if (show(fromDecimal(n[1]!)) === want) return true;
  return false;
}

/**
 * Whether a conflict that `matchQuantities` found (the claim's figure, the text's other value) is the same figures in
 * another arrangement rather than another value: the text also states the claim's figure, as a quantity or in a form
 * not read as one ("day 60"), and the claim itself states the text's other value ("rotating every 90 days, with renewal
 * at 60 days" against "a 90-day certificate is renewed at 60 days"). Which figure belongs to what is then for a person to
 * check; it is no proof of a contradiction (KAN-175 follow-up, D11). Mirrors restated in quantities.py.
 */
export function restated(conflict: { claim: Quantity; evidence: Quantity }, claimQs: Quantity[], text: string, qs: Quantity[] = quantitiesOf(text)): boolean {
  const { claim: c, evidence: e } = conflict;
  if (unreadFigure(c, text, qs)) return true;
  return qs.some((z) => compareQuantities(c, z) === "equal") && claimQs.some((w) => w !== c && compareQuantities(w, e) === "equal");
}

export type QuantityMatch = {
  /** Every quantity of the claim has an equal one in the evidence, stated of the same thing. */
  ok: boolean;
  /** Claim quantities the evidence does not state of the same thing. */
  missing: Quantity[];
  /** Claim quantities the evidence states of the same thing with another value (and states no equal one of it). */
  conflicts: { claim: Quantity; evidence: Quantity }[];
  /** Claim quantities the evidence states only in the other byte scale (GB against GiB). */
  ambiguous: { claim: Quantity; evidence: Quantity }[];
  /**
   * Claim quantities the evidence cannot be tied to one thing for (KAN-164): it gives the equal value and another for
   * two things the claim does not tell apart (the client timeout and the server timeout for "the timeout"), or the
   * equal value for more than the claim names. A person decides.
   */
  unclear: { claim: Quantity; evidence: Quantity[]; facet: QuantityFacet | "subject" }[];
  /** Claim quantities the evidence states with the equal value only for something else (8 GB of storage for 8 GB of memory). */
  misplaced: { claim: Quantity; evidence: Quantity; facet: QuantityFacet | "subject" }[];
  /**
   * Claim quantities stated by an equal figure tied to the same thing by more than a paraphrase's guess: the same subject
   * word, named thing or noun, or a facet both name ("the primary database", "per month").
   */
  anchored: Quantity[];
};

/**
 * How the quantities of a claim fare against an evidence text (KAN-164): a number supports only when it is a figure of
 * the same thing. Among the evidence figures in the claim's family whose context does not mismatch the claim's, the
 * closest decide: equal ones support, unequal ones contradict, a tie between both that a facet the claim leaves out
 * tells apart is unclear. Equal figures of something else never support.
 */
export function matchQuantities(claim: Quantity[], evidence: Quantity[]): QuantityMatch {
  const out: QuantityMatch = { ok: true, missing: [], conflicts: [], ambiguous: [], unclear: [], misplaced: [], anchored: [] };
  // An evidence figure that states one claim figure of the same named thing ("kept for 30 days" for "kept for 30 days")
  // is that figure's: it cannot also contradict another claim figure of the family ("every 6 hours").
  const taken = new Set(
    evidence.filter((e) =>
      claim.some((c) => {
        if (e.family !== c.family || compareQuantities(c, e) !== "equal") return false;
        const r = relate(c.context ?? EMPTY, e.context ?? EMPTY);
        return r.kind === "aligned" && r.subject === "shared";
      }),
    ),
  );
  for (const c of claim) {
    const cc = c.context ?? EMPTY;
    const related = evidence
      .filter((e) => e.family === c.family && (!taken.has(e) || compareQuantities(c, e) === "equal"))
      .map((e) => ({ e, cmp: compareQuantities(c, e), rel: relate(cc, e.context ?? EMPTY) }));
    // Where the evidence ties a figure of this family to the claim's subject (the database), a figure it ties to
    // another subject only (the cache) is of something else. Alone, a subject in other words (a paraphrase) is no mismatch.
    const named = related.some((x) => x.rel.subject === "shared");
    const cands = related.map((x) => (named && x.rel.kind !== "mismatch" && x.rel.subject === "disjoint" ? { ...x, rel: { ...x.rel, kind: "mismatch" as const, facet: "subject" as const, closeness: 0 } } : x));
    const usable = cands.filter((x) => x.rel.kind !== "mismatch");
    const top = Math.max(-1, ...usable.map((x) => x.rel.closeness));
    const best = usable.filter((x) => x.rel.closeness === top);
    const eq = best.filter((x) => x.cmp === "equal");
    const diff = best.filter((x) => x.cmp === "different");
    const eqAligned = eq.find((x) => x.rel.kind === "aligned");
    if (eqAligned) {
      const split = diff.map((d) => [d, distinguishing(cc, eqAligned.e.context ?? EMPTY, d.e.context ?? EMPTY)] as const).find(([, f]) => f);
      // The equal figure is tied to nothing the claim names, while the evidence ties a word of the claim figure's own
      // (not of its sentence's opening, which is about every figure) to another value, one that states another claim
      // figure ("renewal" on the 90-day figure for "renewal at 60 days"): which figure belongs to what is unsure, so it is
      // a conflict that restated() sends to a person, never a quiet support.
      const shadow =
        !split && !eqAligned.rel.anchored && eqAligned.rel.subject === "disjoint"
          ? evidence.find((e) => {
              if (!taken.has(e) || e.family !== c.family || compareQuantities(c, e) !== "different") return false;
              const ec = e.context ?? EMPTY;
              const opening = new Set([...(cc.topic ?? []), ...(ec.topic ?? [])]);
              return cc.subject.some((w) => !opening.has(w) && ec.subject.includes(w));
            })
          : undefined;
      if (shadow) {
        out.ok = false;
        out.missing.push(c);
        out.conflicts.push({ claim: c, evidence: shadow });
        continue;
      }
      if (!split) {
        if (eqAligned.rel.anchored) out.anchored.push(c);
        continue;
      }
      out.ok = false;
      out.missing.push(c);
      out.unclear.push({ claim: c, evidence: [eqAligned.e, split[0].e], facet: split[1]! });
      continue;
    }
    out.ok = false;
    out.missing.push(c);
    if (eq.length) {
      out.unclear.push({ claim: c, evidence: [eq[0]!.e], facet: eq[0]!.rel.facet! });
      continue;
    }
    const amb = best.find((x) => x.cmp === "ambiguous");
    if (amb) {
      out.ambiguous.push({ claim: c, evidence: amb.e });
      continue;
    }
    const conflict = diff.find((x) => x.rel.kind === "aligned");
    if (conflict) {
      out.conflicts.push({ claim: c, evidence: conflict.e });
      continue;
    }
    if (diff.length) {
      out.unclear.push({ claim: c, evidence: [diff[0]!.e], facet: diff[0]!.rel.facet! });
      continue;
    }
    const elsewhere = cands.find((x) => x.cmp === "equal" && x.rel.kind === "mismatch");
    if (elsewhere) out.misplaced.push({ claim: c, evidence: elsewhere.e, facet: elsewhere.rel.facet! });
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
