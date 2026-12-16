"""The search intent of a topic, and whether two topics ask the same of a search engine (KAN-160, D-385).

Pure and deterministic: no model, no network. moks-cms src/lib/editorial/intent.ts holds the same rules, and one
fixture (tests/fixtures/intent_overlap.json) is read by both test suites, so a change made on one side only fails.
See that module for the rules; this one mirrors it line for line.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field

INTENT_VERSION = "intent-v2"
OVERLAP_THRESHOLD = 0.75

INTENT_LABELS = {
    "how_to": "how-to",
    "troubleshooting": "troubleshooting",
    "comparison": "comparison",
    "news": "news",
    "list": "list",
    "informational": "informational",
}

# First match wins. Run on the lower-cased title.
INTENT_RULES: list[tuple[str, re.Pattern[str]]] = [
    ("comparison", re.compile(r"\b(vs\.?|versus|compare|compared|compares|comparing|comparison|alternatives? to|differences? between)\b")),
    (
        "troubleshooting",
        re.compile(
            r"\b(fix|fixes|fixing|troubleshoot|troubleshooting|debug|debugging|error|errors|not working|fails|failing|failed"
            r"|resolve|resolving|crashloopbackoff|oomkilled)\b"
        ),
    ),
    (
        "news",
        re.compile(
            r"\b(release notes|release|released|releases|announces|announced|announcing|launches|launched|now available"
            r"|generally available|what's new|whats new|deprecates|deprecated|introduces)\b"
        ),
    ),
    ("list", re.compile(r"\b(best|top \d+|\d+ (ways|tips|tools|things|mistakes|reasons))\b")),
    (
        "how_to",
        re.compile(
            r"\b(how to|how do|step[- ]by[- ]step|tutorial|set up|setting up|setup|install|installing|configure|configuring"
            r"|deploy|deploying|migrate|migrating|build|building|create|creating|implement|implementing|getting started"
            r"|hands-on)\b"
        ),
    ),
]

# Phrases that name one thing, in the order they are replaced (longer first).
PHRASES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\b(amazon elastic kubernetes service|elastic kubernetes service|amazon eks|aws eks)\b"), "eks"),
    (re.compile(r"\bgoogle kubernetes engine\b"), "gke"),
    (re.compile(r"\bazure kubernetes service\b"), "aks"),
    (re.compile(r"\b(amazon ecs|aws ecs|elastic container service)\b"), "ecs"),
    (re.compile(r"\bargo cd\b"), "argocd"),
    (re.compile(r"\bflux cd\b"), "flux"),
    (re.compile(r"\bgithub actions\b"), "github-actions"),
    (re.compile(r"\bgitlab ci\b"), "gitlab-ci"),
    (re.compile(r"\bjenkins x\b"), "jenkins-x"),
    (re.compile(r"\bcluster autoscaler\b"), "cluster-autoscaler"),
    (re.compile(r"\bhorizontal pod autoscaler\b"), "hpa"),
    (re.compile(r"\bcert manager\b"), "cert-manager"),
    (re.compile(r"\b(let's encrypt|lets encrypt)\b"), "letsencrypt"),
    (re.compile(r"\bretrieval[- ]augmented generation\b"), "rag"),
    (re.compile(r"\bmodel context protocol\b"), "mcp"),
    (re.compile(r"\blarge language models?\b"), "llm"),
    (re.compile(r"\b(amazon s3|aws s3)\b"), "s3"),
    (re.compile(r"\baws lambda\b"), "lambda"),
    (re.compile(r"\bopen telemetry\b"), "opentelemetry"),
    (re.compile(r"\bself hosted\b"), "self-hosted"),
    (re.compile(r"\b(auto[- ]scaling|autoscale|autoscales|autoscaler|autoscalers)\b"), "autoscaling"),
    (re.compile(r"\bspot (instances?|capacity|nodes?|vms?|fleets?)\b"), "spot"),
]

# Single words that name the same thing.
ALIASES = {
    "k8s": "kubernetes",
    "kube": "kubernetes",
    "postgresql": "postgres",
    "fluxcd": "flux",
    "otel": "opentelemetry",
    "llms": "llm",
    "tf": "terraform",
    # intent-v2: cost and saving words ("Reduce EKS costs" asks what "Cutting Amazon EKS spend" asks).
    "spend": "cost",
    "spending": "cost",
    "expense": "cost",
    "reducing": "reduce",
    "reduction": "reduce",
    "cut": "reduce",
    "cutting": "reduce",
    "lower": "reduce",
    "lowering": "reduce",
    "trim": "reduce",
    "trimming": "reduce",
    "slash": "reduce",
    "slashing": "reduce",
    "save": "reduce",
    "saving": "reduce",
    "minimize": "reduce",
    "minimise": "reduce",
    "minimizing": "reduce",
    "minimising": "reduce",
}

# Products, platforms and named technologies: the entities a title is about.
PRODUCTS = frozenset(
    (
        "kubernetes eks aks gke ecs fargate karpenter cluster-autoscaler hpa keda argocd flux terraform opentofu pulumi ansible helm kustomize istio linkerd "
        "cilium calico prometheus grafana loki tempo jaeger opentelemetry datadog docker podman containerd aws gcp azure lambda s3 ec2 iam dynamodb cloudflare "
        "postgres mysql redis kafka rabbitmq mongodb nginx traefik kong envoy cert-manager letsencrypt vault github-actions gitlab-ci jenkins jenkins-x python "
        "typescript javascript golang rust java nodejs react nextjs llm rag mcp langchain crewai litellm openai claude ebpf linux vllm bedrock sagemaker "
        "velero minikube k3s qdrant pgvector pgbouncer"
    ).split(" ")
)

# What a product implies: an article on Karpenter is an article on (node) autoscaling.
CONCEPTS = {
    "karpenter": ["autoscaling"],
    "cluster-autoscaler": ["autoscaling"],
    "hpa": ["autoscaling"],
    "keda": ["autoscaling"],
}

# Words that say how a title asks, not what about: stop words and the intent markers themselves.
GENERIC = frozenset(
    (
        "a an and are as at be by can do does for from how i in into is it its my of on or our the to use using vs versus what what's whats when where which why "
        "with without you your new guide guides tutorial complete ultimate explained explain explainer introduction intro deep dive overview practical production "
        "hands-on hands step step-by-step beginner beginners best top tip tips way ways practice practices good writing write running run set setup up install "
        "installing installation configure configuring deploy deploying fix fixes fixing troubleshoot troubleshooting debug debugging error errors issue issues "
        "problem problems release released releases notes announce announces announced announcing launch launches launched available availability introduces "
        "introducing compare compared comparing comparison alternative alternatives difference differences between pick choose choosing build building create "
        "creating implement implementing getting started start automating automate automated understanding understand learn learning basics fundamentals primer "
        "part series really vs."
    ).split(" ")
)

VERSION = re.compile(r"(?<![a-z0-9.])v?(\d+(?:\.\d+){1,3})(?![\d.]*\d)")
_SPLIT = re.compile(r"[^a-z0-9+#-]+")
_DOTTED = re.compile(r"([a-z0-9])\.(?=[a-z])")
_EDGES = re.compile(r"^[-+#]+|[-]+$")
_PLURAL_KEEP = re.compile(r"(ss|us|is|os|ops)$")


@dataclass(frozen=True)
class IntentSignature:
    intent: str
    primary: str | None
    products: list[str]
    versions: list[str]
    terms: list[str]
    expanded: list[str]


@dataclass(frozen=True)
class IntentComparison:
    overlap: bool
    rule: str
    score: float
    intent: float
    entity: float
    support: float
    shared: list[str] = field(default_factory=list)
    reason: str = ""


def _normalize(text: str) -> str:
    return text.lower().replace("‘", "'").replace("’", "'")


def classify_intent(title: str) -> str:
    t = _normalize(title)
    for kind, pattern in INTENT_RULES:
        if pattern.search(t):
            return kind
    return "informational"


def _term(raw: str) -> str | None:
    w = _EDGES.sub("", raw)
    if len(w) < 2 or w.isdigit() or w in GENERIC:
        return None
    w = ALIASES.get(w, w)
    if w not in PRODUCTS and len(w) > 3 and w.endswith("s") and not _PLURAL_KEEP.search(w):
        w = w[:-1]
    w = ALIASES.get(w, w)
    return None if w in GENERIC else w


def intent_signature(title: str) -> IntentSignature:
    """What a title asks (pure)."""
    t = _normalize(title)
    versions: list[str] = []

    def _version(m: re.Match[str]) -> str:
        if m.group(1) not in versions:
            versions.append(m.group(1))
        return " "

    t = VERSION.sub(_version, t)
    for pattern, to in PHRASES:
        t = pattern.sub(to, t)
    t = _DOTTED.sub(r"\1", t)
    ordered: list[str] = []
    for raw in _SPLIT.split(t):
        w = _term(raw)
        if w and w not in ordered:
            ordered.append(w)
    for v in versions:
        core = "v" + ".".join(v.split(".")[:2])
        if core not in ordered:
            ordered.append(core)
    products = [w for w in ordered if w in PRODUCTS]
    expanded = set(ordered)
    for p in products:
        expanded.update(CONCEPTS.get(p, []))
    return IntentSignature(
        intent=classify_intent(title),
        primary=products[0] if products else None,
        products=sorted(products),
        versions=versions,
        terms=sorted(ordered),
        expanded=sorted(expanded),
    )


def intent_match(a: str, b: str) -> float:
    """1 the same, 0.5 an informational title next to a narrower one (not a comparison), else 0."""
    if a == b:
        return 1.0
    if a == "informational" or b == "informational":
        return 0.0 if "comparison" in (a, b) else 0.5
    return 0.0


def versions_differ(a: list[str], b: list[str]) -> bool:
    """Both name versions and none of one's is the other's, or a prefix of it."""
    if not a or not b:
        return False

    def parts(v: str) -> list[int]:
        return [int(n) for n in v.split(".")]

    def prefix(x: list[int], y: list[int]) -> bool:
        return all(i < len(y) and y[i] == n for i, n in enumerate(x))

    return not any(prefix(parts(x), parts(y)) or prefix(parts(y), parts(x)) for x in a for y in b)


def _round2(x: float) -> float:
    # Math.round in JavaScript rounds halves up; Python's round() rounds them to even.
    return math.floor(x * 100 + 0.5) / 100


def _unit(v: object) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        return 0.0
    return min(1.0, max(0.0, float(v)))


def _fmt(x: float) -> str:
    return f"{x:.2f}"


def _num(x: float) -> str:
    """A number as JavaScript prints it (0.86, 1, 0.5)."""
    return str(int(x)) if x == int(x) else repr(x)


def compare_intent(a: IntentSignature, b: IntentSignature, support: dict | None = None) -> IntentComparison:
    """Whether two signatures ask the same (pure). `support`: evidence about b (an existing article) for a's queries."""
    support = support or {}
    if versions_differ(a.versions, b.versions):
        return IntentComparison(
            False, "different_versions", 0, 0, 0, 0, [], f"Different versions ({', '.join(a.versions)} and {', '.join(b.versions)})."
        )
    intent = intent_match(a.intent, b.intent)
    if intent == 0:
        return IntentComparison(
            False,
            "different_intent",
            0,
            0,
            0,
            0,
            [],
            f"Different search intent: {INTENT_LABELS[a.intent]} and {INTENT_LABELS[b.intent]}.",
        )
    if a.products and b.products and not any(p in b.products for p in a.products):
        return IntentComparison(
            False,
            "different_products",
            0,
            intent,
            0,
            0,
            [],
            f"Different products: {', '.join(a.products)} and {', '.join(b.products)}.",
        )
    shared = [w for w in a.expanded if w in b.expanded]
    if len(shared) < 2:
        return IntentComparison(
            False, "few_shared_terms", 0, intent, 0, 0, shared, f"Too little in common ({', '.join(shared) or 'nothing'})."
        )
    entity = len(shared) / min(len(a.expanded), len(b.expanded))
    shared_raw = len([w for w in a.terms if w in b.terms])
    lexical = shared_raw / (len(a.terms) + len(b.terms) - shared_raw)
    gsc_raw = support.get("gsc")
    gsc = 1 if isinstance(gsc_raw, (int, float)) and not isinstance(gsc_raw, bool) and gsc_raw > 0 else 0
    rag_raw = support.get("rag")
    sup = max(lexical, _unit(rag_raw), gsc)
    score = _round2(0.55 * entity + 0.25 * intent + 0.2 * sup)
    overlap = score >= OVERLAP_THRESHOLD
    evidence = []
    if isinstance(rag_raw, (int, float)) and not isinstance(rag_raw, bool):
        evidence.append(f"similarity {_num(_round2(_unit(rag_raw)))}")
    if gsc:
        evidence.append(f"{_num(float(gsc_raw))} shared Search Console {'query' if gsc_raw == 1 else 'queries'}")  # type: ignore[arg-type]
    how = INTENT_LABELS[a.intent] if a.intent == b.intent else f"{INTENT_LABELS[a.intent]} and {INTENT_LABELS[b.intent]}"
    lead = "Same search intent" if overlap else "Related, below the overlap threshold"
    more = f" ({', '.join(evidence)})" if evidence else ""
    reason = f"{lead} ({how}) about {', '.join(shared)}; score {_fmt(score)}{more}."
    return IntentComparison(
        overlap,
        "same_intent" if overlap else "below_threshold",
        score,
        intent,
        _round2(entity),
        _round2(sup),
        shared,
        reason,
    )


def overlap_hint(title: str, other: str, support: dict | None = None) -> dict:
    """A compact comparison for a strategist's context: whether `title` asks the same as an existing `other`."""
    c = compare_intent(intent_signature(title), intent_signature(other), support)
    return {"overlap": c.overlap, "rule": c.rule, "score": c.score, "reason": c.reason}


def signature_dict(title: str) -> dict:
    s = intent_signature(title)
    return {"version": INTENT_VERSION, "intent": s.intent, "primary": s.primary, "products": s.products, "versions": s.versions}
