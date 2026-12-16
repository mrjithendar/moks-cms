/**
 * KAN-160 (D-385): the search intent of a topic, and whether two topics ask the same of a search engine. Pure and
 * deterministic: no model, no database. seo-agent/app/intent.py holds the same rules (one fixture,
 * seo-agent/tests/fixtures/intent_overlap.json, is read by both test suites, so a change on one side only fails).
 *
 * A signature is what a title asks: its intent class (how-to, troubleshooting, comparison, news, list, informational),
 * the products it names (the first one is its primary entity), the versions it names, and its meaningful terms (with
 * the concepts a product implies: Karpenter is node autoscaling). Two titles overlap when, in this order:
 *   1. they do not name different versions (Kubernetes 1.34 and 1.35 are two topics);
 *   2. their intents are compatible (a how-to and a comparison of the same tool are two topics);
 *   3. they share a product, when both name one (Prometheus and Grafana alerting rules are two topics);
 *   4. they share at least two terms;
 *   5. score = 0.55 × term containment + 0.25 × intent match + 0.2 × support ≥ OVERLAP_THRESHOLD, where support is the
 *      strongest of: their term overlap (Jaccard), the moks-rag similarity of the existing article, and 1 when the
 *      existing article already gets Search Console impressions for the topic's queries.
 * Titles alone reach the threshold only when every term of the shorter one is in the other and the intent is the same;
 * a looser match needs the RAG or Search Console evidence that validation adds.
 */

export const INTENT_VERSION = "intent-v2";
export const OVERLAP_THRESHOLD = 0.75;

export type IntentClass = "how_to" | "troubleshooting" | "comparison" | "news" | "list" | "informational";
export const INTENT_LABELS: Record<IntentClass, string> = {
  how_to: "how-to",
  troubleshooting: "troubleshooting",
  comparison: "comparison",
  news: "news",
  list: "list",
  informational: "informational",
};

/** First match wins. Run on the lower-cased title. */
const INTENT_RULES: [IntentClass, RegExp][] = [
  ["comparison", /\b(vs\.?|versus|compare|compared|compares|comparing|comparison|alternatives? to|differences? between)\b/],
  ["troubleshooting", /\b(fix|fixes|fixing|troubleshoot|troubleshooting|debug|debugging|error|errors|not working|fails|failing|failed|resolve|resolving|crashloopbackoff|oomkilled)\b/],
  ["news", /\b(release notes|release|released|releases|announces|announced|announcing|launches|launched|now available|generally available|what's new|whats new|deprecates|deprecated|introduces)\b/],
  ["list", /\b(best|top \d+|\d+ (ways|tips|tools|things|mistakes|reasons))\b/],
  ["how_to", /\b(how to|how do|step[- ]by[- ]step|tutorial|set up|setting up|setup|install|installing|configure|configuring|deploy|deploying|migrate|migrating|build|building|create|creating|implement|implementing|getting started|hands-on)\b/],
];

/** Phrases that name one thing, in the order they are replaced (longer first). */
const PHRASES: [RegExp, string][] = [
  [/\b(amazon elastic kubernetes service|elastic kubernetes service|amazon eks|aws eks)\b/g, "eks"],
  [/\bgoogle kubernetes engine\b/g, "gke"],
  [/\bazure kubernetes service\b/g, "aks"],
  [/\b(amazon ecs|aws ecs|elastic container service)\b/g, "ecs"],
  [/\bargo cd\b/g, "argocd"],
  [/\bflux cd\b/g, "flux"],
  [/\bgithub actions\b/g, "github-actions"],
  [/\bgitlab ci\b/g, "gitlab-ci"],
  [/\bjenkins x\b/g, "jenkins-x"],
  [/\bcluster autoscaler\b/g, "cluster-autoscaler"],
  [/\bhorizontal pod autoscaler\b/g, "hpa"],
  [/\bcert manager\b/g, "cert-manager"],
  [/\b(let's encrypt|lets encrypt)\b/g, "letsencrypt"],
  [/\bretrieval[- ]augmented generation\b/g, "rag"],
  [/\bmodel context protocol\b/g, "mcp"],
  [/\blarge language models?\b/g, "llm"],
  [/\b(amazon s3|aws s3)\b/g, "s3"],
  [/\baws lambda\b/g, "lambda"],
  [/\bopen telemetry\b/g, "opentelemetry"],
  [/\bself hosted\b/g, "self-hosted"],
  [/\b(auto[- ]scaling|autoscale|autoscales|autoscaler|autoscalers)\b/g, "autoscaling"],
  [/\bspot (instances?|capacity|nodes?|vms?|fleets?)\b/g, "spot"],
];

/** Single words that name the same thing. */
const ALIASES: Record<string, string> = {
  k8s: "kubernetes",
  kube: "kubernetes",
  postgresql: "postgres",
  fluxcd: "flux",
  otel: "opentelemetry",
  llms: "llm",
  tf: "terraform",
  // intent-v2: cost and saving words ("Reduce EKS costs" asks what "Cutting Amazon EKS spend" asks).
  spend: "cost",
  spending: "cost",
  expense: "cost",
  reducing: "reduce",
  reduction: "reduce",
  cut: "reduce",
  cutting: "reduce",
  lower: "reduce",
  lowering: "reduce",
  trim: "reduce",
  trimming: "reduce",
  slash: "reduce",
  slashing: "reduce",
  save: "reduce",
  saving: "reduce",
  minimize: "reduce",
  minimise: "reduce",
  minimizing: "reduce",
  minimising: "reduce",
};

/** Products, platforms and named technologies: the entities a title is about. */
export const PRODUCTS = new Set(
  (
    "kubernetes eks aks gke ecs fargate karpenter cluster-autoscaler hpa keda argocd flux terraform opentofu pulumi ansible helm kustomize istio linkerd " +
    "cilium calico prometheus grafana loki tempo jaeger opentelemetry datadog docker podman containerd aws gcp azure lambda s3 ec2 iam dynamodb cloudflare " +
    "postgres mysql redis kafka rabbitmq mongodb nginx traefik kong envoy cert-manager letsencrypt vault github-actions gitlab-ci jenkins jenkins-x python " +
    "typescript javascript golang rust java nodejs react nextjs llm rag mcp langchain crewai litellm openai claude ebpf linux vllm bedrock sagemaker " +
    "velero minikube k3s qdrant pgvector pgbouncer"
  ).split(" "),
);

/** What a product implies: an article on Karpenter is an article on (node) autoscaling. */
const CONCEPTS: Record<string, string[]> = { karpenter: ["autoscaling"], "cluster-autoscaler": ["autoscaling"], hpa: ["autoscaling"], keda: ["autoscaling"] };

/** Words that say how a title asks, not what about: stop words and the intent markers themselves. */
const GENERIC = new Set(
  (
    "a an and are as at be by can do does for from how i in into is it its my of on or our the to use using vs versus what what's whats when where which why " +
    "with without you your new guide guides tutorial complete ultimate explained explain explainer introduction intro deep dive overview practical production " +
    "hands-on hands step step-by-step beginner beginners best top tip tips way ways practice practices good writing write running run set setup up install " +
    "installing installation configure configuring deploy deploying fix fixes fixing troubleshoot troubleshooting debug debugging error errors issue issues " +
    "problem problems release released releases notes announce announces announced announcing launch launches launched available availability introduces " +
    "introducing compare compared comparing comparison alternative alternatives difference differences between pick choose choosing build building create " +
    "creating implement implementing getting started start automating automate automated understanding understand learn learning basics fundamentals primer " +
    "part series really vs."
  ).split(" "),
);

const VERSION = /(?<![a-z0-9.])v?(\d+(?:\.\d+){1,3})(?![\d.]*\d)/g;

export type IntentSignature = {
  intent: IntentClass;
  /** The first product the title names, or null. */
  primary: string | null;
  /** Products named, sorted. */
  products: string[];
  /** Versions named, as written without a leading v ("1.35", "3.13.0"). */
  versions: string[];
  /** Meaningful terms (products included, versions as "v1.35"), sorted. */
  terms: string[];
  /** terms plus the concepts its products imply, sorted. */
  expanded: string[];
};

const normalize = (text: string) => text.toLowerCase().replace(/[‘’]/g, "'");

export function classifyIntent(title: string): IntentClass {
  const t = normalize(title);
  for (const [k, re] of INTENT_RULES) if (re.test(t)) return k;
  return "informational";
}

function term(raw: string): string | null {
  let w = raw.replace(/^[-+#]+|[-]+$/g, "");
  if (w.length < 2 || /^\d+$/.test(w) || GENERIC.has(w)) return null;
  w = ALIASES[w] ?? w;
  if (!PRODUCTS.has(w) && w.length > 3 && w.endsWith("s") && !/(ss|us|is|os|ops)$/.test(w)) w = w.slice(0, -1);
  w = ALIASES[w] ?? w;
  return GENERIC.has(w) ? null : w;
}

/** What a title asks (pure). */
export function intentSignature(title: string): IntentSignature {
  let t = normalize(title);
  const versions: string[] = [];
  t = t.replace(VERSION, (_m, v: string) => {
    if (!versions.includes(v)) versions.push(v);
    return " ";
  });
  for (const [re, to] of PHRASES) t = t.replace(re, to);
  t = t.replace(/([a-z0-9])\.(?=[a-z])/g, "$1");
  const ordered: string[] = [];
  for (const raw of t.split(/[^a-z0-9+#-]+/)) {
    const w = term(raw);
    if (w && !ordered.includes(w)) ordered.push(w);
  }
  for (const v of versions) {
    const core = `v${v.split(".").slice(0, 2).join(".")}`;
    if (!ordered.includes(core)) ordered.push(core);
  }
  const products = ordered.filter((w) => PRODUCTS.has(w));
  const expanded = new Set(ordered);
  for (const p of products) for (const c of CONCEPTS[p] ?? []) expanded.add(c);
  return { intent: classifyIntent(title), primary: products[0] ?? null, products: [...products].sort(), versions, terms: [...ordered].sort(), expanded: [...expanded].sort() };
}

/** How compatible two intents are: 1 the same, 0.5 an informational title next to a narrower one, else 0. */
export function intentMatch(a: IntentClass, b: IntentClass): number {
  if (a === b) return 1;
  if (a === "informational" || b === "informational") return a === "comparison" || b === "comparison" ? 0 : 0.5;
  return 0;
}

const parts = (v: string) => v.split(".").map(Number);
/** Both name versions and none of one's is the other's, or a prefix of it ("1.35" = "1.35.0"; "1.35" ≠ "1.34"). */
export function versionsDiffer(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return false;
  const prefix = (x: number[], y: number[]) => x.every((n, i) => y[i] === n);
  return !a.some((x) => b.some((y) => prefix(parts(x), parts(y)) || prefix(parts(y), parts(x))));
}

export type OverlapSupport = { rag?: number | null; gsc?: number | null };
export type OverlapRule = "different_versions" | "different_intent" | "different_products" | "few_shared_terms" | "below_threshold" | "same_intent";
export type IntentComparison = {
  overlap: boolean;
  rule: OverlapRule;
  /** 0–1, two decimals. 0 when a rule before the score decided. */
  score: number;
  intent: number;
  entity: number;
  support: number;
  shared: string[];
  reason: string;
};

const round2 = (x: number) => Math.round(x * 100) / 100;
const unit = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Whether two signatures ask the same (pure). `support` is evidence about b (an existing article) for a's queries. */
export function compareIntent(a: IntentSignature, b: IntentSignature, support: OverlapSupport = {}): IntentComparison {
  const none = { score: 0, intent: 0, entity: 0, support: 0, shared: [] as string[], overlap: false };
  if (versionsDiffer(a.versions, b.versions)) return { ...none, rule: "different_versions", reason: `Different versions (${a.versions.join(", ")} and ${b.versions.join(", ")}).` };
  const intent = intentMatch(a.intent, b.intent);
  if (intent === 0) return { ...none, rule: "different_intent", reason: `Different search intent: ${INTENT_LABELS[a.intent]} and ${INTENT_LABELS[b.intent]}.` };
  if (a.products.length && b.products.length && !a.products.some((p) => b.products.includes(p)))
    return { ...none, intent, rule: "different_products", reason: `Different products: ${a.products.join(", ")} and ${b.products.join(", ")}.` };
  const shared = a.expanded.filter((w) => b.expanded.includes(w));
  if (shared.length < 2) return { ...none, intent, shared, rule: "few_shared_terms", reason: `Too little in common (${shared.join(", ") || "nothing"}).` };
  const entity = shared.length / Math.min(a.expanded.length, b.expanded.length);
  const sharedRaw = a.terms.filter((w) => b.terms.includes(w)).length;
  const lexical = sharedRaw / (a.terms.length + b.terms.length - sharedRaw);
  const gsc = typeof support.gsc === "number" && support.gsc > 0 ? 1 : 0;
  const sup = Math.max(lexical, unit(support.rag), gsc);
  const score = round2(0.55 * entity + 0.25 * intent + 0.2 * sup);
  const overlap = score >= OVERLAP_THRESHOLD;
  const evidence = [typeof support.rag === "number" ? `similarity ${round2(unit(support.rag))}` : null, gsc ? `${support.gsc} shared Search Console ${support.gsc === 1 ? "query" : "queries"}` : null].filter(Boolean);
  const how = a.intent === b.intent ? `${INTENT_LABELS[a.intent]}` : `${INTENT_LABELS[a.intent]} and ${INTENT_LABELS[b.intent]}`;
  const reason = `${overlap ? "Same search intent" : "Related, below the overlap threshold"} (${how}) about ${shared.join(", ")}; score ${score.toFixed(2)}${evidence.length ? ` (${evidence.join(", ")})` : ""}.`;
  return { overlap, rule: overlap ? "same_intent" : "below_threshold", score, intent, entity: round2(entity), support: round2(sup), shared, reason };
}

export type OverlapTarget = { kind: "article" | "topic" | "calendar"; id: string; title: string; path?: string | null; support?: OverlapSupport };
export type OverlapMatch = { target: OverlapTarget; comparison: IntentComparison; title: string };

/**
 * The existing item a topic asks the same as, or null (pure). `titles`: the topic's titles (original and improved);
 * each is compared with every target and the highest score wins; on a tie, articles before topics before calendar
 * entries, then the order given (deterministic).
 */
export function bestOverlap(titles: string[], targets: OverlapTarget[], cache: Map<string, IntentSignature> = new Map()): OverlapMatch | null {
  const sig = (t: string) => {
    let s = cache.get(t);
    if (!s) cache.set(t, (s = intentSignature(t)));
    return s;
  };
  const rank = { article: 0, topic: 1, calendar: 2 } as const;
  let best: OverlapMatch | null = null;
  for (const title of [...new Set(titles.map((x) => x.trim()).filter(Boolean))]) {
    const mine = sig(title);
    for (const target of targets) {
      if (!target.title.trim()) continue;
      const c = compareIntent(mine, sig(target.title), target.support);
      if (!c.overlap) continue;
      if (!best || c.score > best.comparison.score || (c.score === best.comparison.score && rank[target.kind] < rank[best.target.kind])) best = { target, comparison: c, title };
    }
  }
  return best;
}

/** What is stored on the topic (seo_topic_candidates.validation.intentOverlap) and shown in its Calendar details. */
export type StoredIntentOverlap = {
  version: string;
  /** update_existing: an article already answers it; merge: an open topic or calendar entry does; kept: a person's own topic. */
  outcome: "update_existing" | "merge" | "kept";
  score: number;
  rule: OverlapRule;
  target: { kind: OverlapTarget["kind"]; id: string; title: string; path: string | null };
  signature: Pick<IntentSignature, "intent" | "primary" | "products" | "versions">;
  reason: string;
};

export function storedOverlap(m: OverlapMatch, applied: boolean, cache?: Map<string, IntentSignature>): StoredIntentOverlap {
  const s = cache?.get(m.title) ?? intentSignature(m.title);
  const outcome = !applied ? "kept" : m.target.kind === "article" ? "update_existing" : "merge";
  const where = m.target.kind === "article" ? `your article “${m.target.title}”${m.target.path ? ` (${m.target.path})` : ""}` : m.target.kind === "topic" ? `the open topic “${m.target.title}”` : `the calendar entry “${m.target.title}”`;
  const then = outcome === "update_existing" ? " Update that article instead (Content audit)." : outcome === "merge" ? " Merged into it." : " Kept because you added it yourself; check before writing.";
  return {
    version: INTENT_VERSION,
    outcome,
    score: m.comparison.score,
    rule: m.comparison.rule,
    target: { kind: m.target.kind, id: m.target.id, title: m.target.title, path: m.target.path ?? null },
    signature: { intent: s.intent, primary: s.primary, products: s.products, versions: s.versions },
    reason: `Asks the same as ${where}: ${m.comparison.reason.charAt(0).toLowerCase()}${m.comparison.reason.slice(1)}${then}`.slice(0, 1000),
  };
}
