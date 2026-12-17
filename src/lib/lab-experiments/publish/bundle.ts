import { createHash } from "node:crypto";
import type { RawRecord, Summary } from "../benchmark/analysis";
import { PINS } from "../generator/templates";
import type { SourceFile } from "../generator/generate";
import { scanText } from "../media/safety";
import { canonicalJson, type ExperimentSpec } from "../spec";

/**
 * The reproducible bundle of one Lab experiment (KAN-216, Phase 37, D-421). A pure function of stored data: the
 * versioned specification (owner and account withheld), the generated source exactly as the run used it, sanitised
 * results, the reproduction cost (measured and projected, labelled), approved evidence links and the verified teardown
 * report. Every path must be on the allowlist and every file passes the secret and account-data scan; anything else
 * blocks the bundle. Nothing here reads the clock, the network or the environment.
 */

export const PUBLISH_VERSION = "lab-publish/v1";
const KiB = 1024;
const MiB = 1024 * KiB;
export const LIMITS = { file: 512 * KiB, rawFile: 6 * MiB, total: 10 * MiB, files: 400 } as const;
export const WITHHELD = "withheld";

export type BundleFile = { path: string; content: string; mode?: "0644" | "0755" };
export type BundleFinding = { code: string; path: string; detail: string };

/** Paths a bundle may contain, relative to experiments/<experimentId>/ in the code repository. */
const ALLOW: RegExp[] = [
  /^(README\.md|TEARDOWN\.md|spec\.json|locks\.json|evidence\.json|reproduce\.sh)$/,
  /^results\/(summary\.json|cost\.json|raw\.jsonl)$/,
  /^source\/(\.gitignore|README\.md|manifest\.json|build\.sh)$/,
  /^source\/handlers\/python\/[a-z_]{1,40}\.py$/,
  /^source\/handlers\/go\/(main\.go|go\.mod|go\.sum)$/,
  /^source\/harness\/[a-z_]{1,40}\.(py|json)$/,
  /^source\/terraform\/(modules\/[a-z0-9-]{1,40}\/v\d{1,3}|cells\/\d{2,5})\/([a-z_]{1,40}\.tf|\.terraform\.lock\.hcl)$/,
  /^source\/fixtures\/(payloads|errors|expected)\/[a-z0-9-]{1,60}\.json$/,
];

/** Never published, whatever the allowlist says: state, plans, provider caches, variables, credentials, builds, media. */
const DENY: { code: string; re: RegExp }[] = [
  { code: "terraform_state", re: /\.tfstate(\.|$)|(^|\/)terraform\.tfstate/i },
  { code: "terraform_plan", re: /\.tfplan$|(^|\/)plan(\.out|\.json|\.bin)?$|(^|\/)tfplan/i },
  { code: "provider_cache", re: /(^|\/)\.terraform\//i },
  { code: "variables_file", re: /\.tfvars(\.json)?$|\.auto\.tfvars/i },
  { code: "credentials_file", re: /(^|\/)(\.env(\..*)?|credentials(\.json)?|\.aws\/|\.netrc|\.npmrc|\.pypirc)$|\.(pem|key|p12|pfx|jks)$|(^|\/)id_(rsa|ed25519|ecdsa)/i },
  { code: "built_package", re: /(^|\/)(dist|build|target|node_modules|__pycache__)\/|\.(zip|whl|tar|gz|tgz|jar|so|exe|pyc)$|(^|\/)bootstrap$/i },
  { code: "large_media", re: /\.(png|jpe?g|gif|webp|svg|webm|mp4|mov|mkv|avi|mp3|wav|pdf)$/i },
];

/** Account data, beyond the credential shapes `scanText` finds: AWS account ids in ARNs and the run's own identifiers. */
const ARN_ACCOUNT = /arn:aws[a-z-]*:[a-z0-9-]*:[a-z0-9-]*:\d{12}:/g;
const BARE_ACCOUNT = /\b(account[_ -]?id|owner[_ -]?id|aws[_ -]?account)\b["']?\s*[:=]\s*["']?\d{12}\b/gi;

/**
 * What links a bundle may carry (KAN-216 watermark follow-up, D-433): `approved` is the exact public address of every
 * approved MOKS-Labs branded copy the bundle links; any other media address, an embedded picture or video, a signed or
 * admin address, and the "Verified by MOKS-Labs" wording without signed evidence (`verified`) block the bundle.
 */
export type LinkPolicy = { approved: readonly string[]; verified: boolean };
export type ScanContext = { accountRefs: string[]; stateBuckets: string[]; stateKeys: string[]; withheld: string[]; links?: LinkPolicy };

export function sha256(s: string | Buffer): string {
  return createHash("sha256").update(s).digest("hex");
}

/** Problems with one path (allowlist, deny list, traversal). */
export function pathFindings(path: string): BundleFinding[] {
  const out: BundleFinding[] = [];
  if (!path || path.startsWith("/") || path.includes("\\") || path.split("/").some((p) => p === ".." || p === "." || p === "") || /[\0-\x1f]/.test(path)) {
    return [{ code: "unsafe_path", path, detail: "Paths are relative, without '.', '..', empty or control characters." }];
  }
  for (const d of DENY) if (d.re.test(path)) out.push({ code: d.code, path, detail: "This kind of file is never published." });
  if (!out.length && !ALLOW.some((re) => re.test(path))) out.push({ code: "not_allowed", path, detail: "The path is not on the publication allowlist." });
  return out;
}

/** Secrets and account data in one file's text (codes and counts only: matched text is never returned). */
export function contentFindings(path: string, content: string, ctx: ScanContext): BundleFinding[] {
  const out: BundleFinding[] = scanText(content).map((f) => ({ code: `secret:${f.code}`, path, detail: f.detail }));
  const arn = content.match(ARN_ACCOUNT)?.length ?? 0;
  if (arn) out.push({ code: "account:arn", path, detail: `${arn} ARN(s) with an account id` });
  const bare = content.match(BARE_ACCOUNT)?.length ?? 0;
  if (bare) out.push({ code: "account:id", path, detail: `${bare} account id assignment(s)` });
  const named: [string, string[]][] = [
    ["account:ref", ctx.accountRefs],
    ["account:state_bucket", ctx.stateBuckets],
    ["account:state_key", ctx.stateKeys],
    ["withheld", ctx.withheld],
  ];
  for (const [code, values] of named) {
    const n = values.filter((v) => v && v.length >= 4 && content.includes(v)).length;
    if (n) out.push({ code, path, detail: `${n} value(s) that identify the account, state or owner` });
  }
  return out;
}

/** Addresses in text: http(s) and protocol-relative ones, wherever they sit (Markdown, HTML, JSON, comments). */
const URL_IN_TEXT = /(?:\bhttps?:)?\/\/[^\s<>()"'`\]\\]+/gi;
const EMBEDDED_MEDIA = /\bdata:(?:image|video|audio)\/[a-z0-9.+-]+[;,]/gi;
const MEDIA_FILE = /\.(png|jpe?g|gif|webp|avif|svg|bmp|tiff?|webm|mp4|m4v|mov|mkv|avi|pdf)$/i;
/** Signed or temporary addresses (S3/R2 presigning, SAS, tokens): private by definition. */
const SIGNED_QUERY = /[?&](x-amz-(signature|credential|security-token)|signature|sig|token|access_token|se|sv|expires)=/i;
/** The CMS's own private surfaces, and the private masters' storage, never appear in a public bundle. */
const PRIVATE_PATH = /\/(api\/(admin|internal)|admin|internal|lab\/media\/brand)(\/|$)|\/masters?\//i;
/** Where branded Lab copies live in public storage (D-430): every address under it must be an approved copy. */
const LAB_MEDIA_PATH = /\/media\/lab\//i;
export const VERIFIED_BADGE = /verified\s+by\s+>?_?\s*moks[\s-]?labs/i;

function trimUrl(u: string): string {
  return u.replace(/[.,;:!?*_]+$/, "");
}

/**
 * Links and embedded media in one file (counts only). Each address is judged on its own: a private one (signed, admin,
 * internal or master) is refused outright; a media file or anything under the public Lab media path must be exactly one
 * of the approved branded copies. Other addresses (documentation, registries) pass.
 */
export function linkFindings(path: string, content: string, policy: LinkPolicy): BundleFinding[] {
  const out: BundleFinding[] = [];
  const approved = new Set(policy.approved);
  let privateLinks = 0;
  let unapproved = 0;
  for (const raw of content.match(URL_IN_TEXT) ?? []) {
    const url = trimUrl(raw);
    let pathname = url;
    let query = "";
    try {
      const u = new URL(url.startsWith("//") ? `https:${url}` : url);
      pathname = u.pathname;
      query = u.search;
    } catch {
      // Not a parseable address: judge the text as written.
    }
    if (SIGNED_QUERY.test(query) || PRIVATE_PATH.test(pathname)) {
      privateLinks++;
      continue;
    }
    if ((MEDIA_FILE.test(pathname) || LAB_MEDIA_PATH.test(pathname)) && !approved.has(url)) unapproved++;
  }
  if (privateLinks) out.push({ code: "private_link", path, detail: `${privateLinks} signed, admin or private address(es): only public branded copies may be linked.` });
  if (unapproved) out.push({ code: "unapproved_media", path, detail: `${unapproved} media address(es) that are not an approved MOKS-Labs branded copy of this run.` });
  const embedded = content.match(EMBEDDED_MEDIA)?.length ?? 0;
  if (embedded) out.push({ code: "embedded_media", path, detail: `${embedded} embedded picture(s) or video(s): bundles link approved branded copies instead.` });
  if (!policy.verified && VERIFIED_BADGE.test(content)) out.push({ code: "unverified_badge", path, detail: "Says \"Verified by MOKS-Labs\", but the run has no signed Lab evidence that passed its check." });
  return out;
}

/** Every reason the bundle cannot be published. Empty means it passed the allowlist, size limits and scans. */
export function checkBundle(files: readonly BundleFile[], ctx: ScanContext): BundleFinding[] {
  const out: BundleFinding[] = [];
  const seen = new Set<string>();
  let total = 0;
  if (files.length > LIMITS.files) out.push({ code: "too_many_files", path: "", detail: `${files.length} files, limit ${LIMITS.files}` });
  for (const f of files) {
    if (seen.has(f.path)) out.push({ code: "duplicate_path", path: f.path, detail: "The path appears twice." });
    seen.add(f.path);
    out.push(...pathFindings(f.path));
    const bytes = Buffer.byteLength(f.content);
    total += bytes;
    const limit = f.path === "results/raw.jsonl" ? LIMITS.rawFile : LIMITS.file;
    if (bytes > limit) out.push({ code: "too_large", path: f.path, detail: `${bytes} bytes, limit ${limit}` });
    if (f.content.includes("\0")) out.push({ code: "binary", path: f.path, detail: "Only text files are published." });
    out.push(...contentFindings(f.path, f.content, ctx));
    out.push(...linkFindings(f.path, f.content, ctx.links ?? { approved: [], verified: false }));
  }
  if (total > LIMITS.total) out.push({ code: "bundle_too_large", path: "", detail: `${total} bytes, limit ${LIMITS.total}` });
  return out;
}

/** The bundle's digest: SHA-256 over each path, mode and content hash, in path order. Same files, same digest. */
export function bundleDigest(files: readonly BundleFile[]): string {
  const lines = [...files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((f) => `${f.path}\0${f.mode ?? "0644"}\0${sha256(f.content)}\n`)
    .join("");
  return sha256(`${PUBLISH_VERSION}\n${lines}`);
}

/**
 * A published MOKS-Labs branded copy (D-430): sha256 is the copy's own, masterSha256 the private original's. `revision`
 * is the asset's source revision and `variant` the copy's; together with the brand version and digest they are the
 * manifest entry each link is checked against before export (D-433).
 */
export type EvidenceLink = { assetId: string; kind: string; variant: string; revision: string; sha256: string; masterSha256: string; brandVersion: number; brandDigest: string; r2Key: string; url: string; altText: string; caption: string };
/** Signed Lab evidence for the run (D-408). Only `signed: true` earns "Verified by MOKS-Labs"; `note` says why not. */
export type RunVerification = { signed: boolean; note: string };
export type TeardownReport = {
  runId: string;
  phase: string;
  outcome: string | null;
  region: string;
  sourceDigest: string;
  appliedAt: string | null;
  destroyedAt: string | null;
  verifiedAt: string | null;
  destroyAttempts: number;
  /** Resource types and counts left after destroy (sanitised inventory: no names, ARNs or ids). */
  remaining: { type: string; count: number }[];
};

export type BundleInput = {
  spec: ExperimentSpec;
  specDigest: string;
  source: readonly SourceFile[];
  summary: Summary;
  summaryId: string;
  raw: readonly RawRecord[];
  teardown: TeardownReport;
  evidence: readonly EvidenceLink[];
  verification?: RunVerification;
};

const json = (v: unknown) => `${JSON.stringify(JSON.parse(canonicalJson(v)), null, 2)}\n`;

/** The specification as published: the owner and the account reference are withheld, everything else is the record. */
export function publishedSpec(spec: ExperimentSpec, specDigest: string) {
  return {
    publishedFrom: { specDigest, note: "teardownOwner and target.accountId are withheld; the digest is of the stored specification." },
    ...spec,
    target: { ...spec.target, accountId: spec.target.accountId ? WITHHELD : null },
    teardownOwner: WITHHELD,
  };
}

/** Raw records without request ids: what a reader needs to recompute every statistic, nothing that identifies a call. */
export function sanitisedRaw(raw: readonly RawRecord[]): string {
  return raw.map((r) => JSON.stringify(JSON.parse(canonicalJson({ ...r, requestId: undefined })))).join("\n") + (raw.length ? "\n" : "");
}

/** The generator's README names the teardown owner: replace it, and record that the file differs from the manifest. */
function redactedSource(source: readonly SourceFile[], owner: string): { files: BundleFile[]; redacted: { path: string; manifestSha256: string; publishedSha256: string }[] } {
  const redacted: { path: string; manifestSha256: string; publishedSha256: string }[] = [];
  const files = source.map((f) => {
    if (!owner || owner.length < 3 || !f.content.includes(owner)) return { path: `source/${f.path}`, content: f.content, mode: f.mode };
    const content = f.content.split(owner).join("the experiment owner");
    redacted.push({ path: f.path, manifestSha256: sha256(f.content), publishedSha256: sha256(content) });
    return { path: `source/${f.path}`, content, mode: f.mode };
  });
  return { files, redacted };
}

export function reproduceSh(experimentId: string, redacted: readonly string[]): string {
  return `#!/usr/bin/env bash
# Reproduce experiment ${experimentId} from a clean checkout (${PUBLISH_VERSION}).
# Default: fixtures only. No cloud credentials are read and nothing is applied, so nothing is spent.
#   ./reproduce.sh            check every source file against source/manifest.json, then run both handlers on the fixtures
#   ./reproduce.sh apply      refused unless LAB_ALLOW_PAID_APPLY=yes: applying creates real, billed AWS resources
set -euo pipefail
cd "$(dirname "$0")"
mode="\${1:-fixtures}"
if [ "$mode" = "apply" ]; then
  if [ "\${LAB_ALLOW_PAID_APPLY:-}" != "yes" ]; then
    echo "Refusing to apply: this creates billed AWS resources. Set LAB_ALLOW_PAID_APPLY=yes to accept the cost and follow source/README.md." >&2
    exit 2
  fi
  echo "Paid apply accepted. Build with source/build.sh, then plan and apply each cell under source/terraform/cells with your own account." >&2
  exit 0
fi
if [ "$mode" != "fixtures" ]; then echo "usage: ./reproduce.sh [fixtures|apply]" >&2; exit 64; fi
python3 - "$@" <<'PY'
import hashlib, json, os, subprocess, sys
REDACTED = set(${JSON.stringify([...redacted])})
manifest = json.load(open("source/manifest.json"))
bad = []
for f in manifest["files"]:
    if f["path"] in REDACTED:
        continue
    with open(os.path.join("source", f["path"]), "rb") as h:
        if hashlib.sha256(h.read()).hexdigest() != f["sha256"]:
            bad.append(f["path"])
if bad:
    sys.exit("source differs from manifest: " + ", ".join(bad))
print("manifest: %d files match (%d redacted, listed in evidence.json)" % (len(manifest["files"]) - len(REDACTED), len(REDACTED)))
cases = []
for group in ("payloads", "errors"):
    d = os.path.join("source", "fixtures", group)
    for name in sorted(os.listdir(d)):
        cases.append((os.path.join(d, name), os.path.join("source", "fixtures", "expected", name)))
runners = [("python", ["python3", "source/handlers/python/handler.py"], None)]
if os.environ.get("REPRODUCE_GO") == "1":
    subprocess.run(["go", "build", "-o", os.path.abspath(".reproduce-go"), "."], cwd="source/handlers/go", check=True)
    runners.append(("go", [os.path.abspath(".reproduce-go")], None))
failed = 0
for label, argv, _ in runners:
    for src, exp in cases:
        with open(src, "rb") as h:
            out = subprocess.run(argv, input=h.read(), capture_output=True, check=True).stdout
        if json.loads(out) != json.load(open(exp)):
            failed += 1
            print("MISMATCH %s %s" % (label, os.path.basename(src)))
    print("%s: %d fixtures checked" % (label, len(cases)))
if os.path.exists(".reproduce-go"):
    os.remove(".reproduce-go")
sys.exit(1 if failed else 0)
PY
echo "Reproduced with fixtures. No infrastructure was applied."
`;
}

function readmeMd(input: BundleInput, redacted: readonly string[]): string {
  const { spec, summary, teardown } = input;
  const cost = summary.cost;
  const measured = cost.measured ? `$${cost.measured.usd.toFixed(4)} measured from ${cost.measured.billingLines} billing line(s) (${cost.measured.source})` : "not measured";
  const comparisons = summary.comparisons
    .map((c) => `| ${c.memoryMb} MB | ${c.payload} | ${c.start} | ${c.goMinusPyMs === null ? "n/a" : c.goMinusPyMs.toFixed(2)} | ${c.ci95 ? `${c.ci95[0].toFixed(2)} to ${c.ci95[1].toFixed(2)}` : "n/a"} | ${c.reading} |`)
    .join("\n");
  return `# ${spec.title}

Experiment \`${spec.experimentId}\`, specification \`${input.specDigest}\`, recipe \`${spec.recipe.id}\` v${spec.recipe.version},
source digest \`${teardown.sourceDigest}\`, analysis \`${summary.analysisVersion}\` over raw digest \`${summary.rawDigest}\`.
Bundle format ${PUBLISH_VERSION}.

**Question.** ${spec.researchQuestion}

**Hypothesis.** ${spec.hypothesis}

## Methodology

${summary.methodology.map((m) => `- ${m}`).join("\n")}

Configuration: ${summary.configuration.region}, ${summary.configuration.architecture}, concurrency ${summary.configuration.concurrency},
memory ${summary.configuration.memoryMb.map((m) => `${m} MB`).join(", ")}, payloads ${summary.configuration.payloads.join(", ")}.

## Results

${summary.counts.records} records (${summary.counts.ok} ok, ${summary.counts.error} errors, ${summary.counts.throttled} throttled, ${summary.counts.mismatch} mismatches).
Billed duration difference, Go minus Python, with a 95% interval:

| Memory | Payload | Start | Go − Python (ms) | 95% interval | Reading |
| --- | --- | --- | --- | --- | --- |
${comparisons || "| n/a | n/a | n/a | n/a | n/a | No comparison passed the analysis checks. |"}

Full summary: \`results/summary.json\`. Every raw record (request ids removed): \`results/raw.jsonl\`.

## Cost

Reproduction cost: ${measured}. Per-million-invocation figures in \`results/cost.json\` are **projections** from
published prices (${cost.basis ?? "no price basis recorded"}), not measurements. ${cost.note}

## Reproduce

\`./reproduce.sh\` checks every source file against \`source/manifest.json\` and runs the handlers on the fixtures. It reads
no credentials and applies nothing. \`./reproduce.sh apply\` refuses unless \`LAB_ALLOW_PAID_APPLY=yes\`, because applying
creates billed resources in your own AWS account. Pins: Terraform ${PINS.terraform}, see \`locks.json\`.

## Evidence

${evidenceSection(input)}

## Teardown

See \`TEARDOWN.md\`: destroyed ${teardown.destroyedAt ?? "not recorded"}, verified ${teardown.verifiedAt ?? "not verified"}.

## Limitations

${[...summary.limitations, ...(redacted.length ? [`${redacted.join(", ")} differ from the manifest only where the teardown owner is withheld.`] : []), "The teardown owner and the cloud account are withheld from this bundle."]
  .map((l) => `- ${l}`)
  .join("\n")}
`;
}

/**
 * The evidence list: every picture and video is an approved MOKS-Labs branded copy, linked by its public address, with
 * its own checksum and the private original's. The verification badge is written only for signed evidence.
 */
function evidenceSection(input: BundleInput): string {
  const v = input.verification ?? { signed: false, note: "No signed Lab evidence was supplied for this run." };
  const lines = input.evidence.length
    ? input.evidence.map((e) => `- [${e.caption}](${e.url}) (${e.kind}, MOKS-Labs branded copy, sha256 \`${e.sha256.slice(0, 16)}…\`, original \`${e.masterSha256.slice(0, 16)}…\`)`)
    : ["- No approved media."];
  const status = v.signed ? "Verified by MOKS-Labs: the run's signed Lab evidence passed its check." : `Not verified by signed Lab evidence. ${v.note}`;
  return `${status}\n\n${lines.join("\n")}\n\nPictures and videos carry the MOKS-Labs mark. The sanitised originals stay private; source code, raw records and numbers are published unmarked.`;
}

function teardownMd(t: TeardownReport): string {
  return `# Teardown report

| | |
| --- | --- |
| Run | \`${t.runId}\` |
| Phase | ${t.phase} |
| Outcome | ${t.outcome ?? "none"} |
| Region | ${t.region} |
| Applied | ${t.appliedAt ?? "not applied"} |
| Destroyed | ${t.destroyedAt ?? "not recorded"} |
| Verified empty | ${t.verifiedAt ?? "not verified"} |
| Destroy attempts | ${t.destroyAttempts} |

Resources remaining after destroy, by type: ${t.remaining.length ? t.remaining.map((r) => `${r.type} × ${r.count}`).join(", ") : "none"}.
`;
}

export type Bundle = { files: BundleFile[]; digest: string; findings: BundleFinding[]; redacted: string[] };

/** Builds and checks the bundle. Findings never carry matched text, so they are safe to store and show. */
export function buildBundle(input: BundleInput, ctx: Omit<ScanContext, "withheld">): Bundle {
  const owner = input.spec.teardownOwner;
  const src = redactedSource(input.source, owner);
  const redacted = src.redacted.map((r) => r.path);
  const files: BundleFile[] = [
    { path: "README.md", content: readmeMd(input, redacted) },
    { path: "spec.json", content: json(publishedSpec(input.spec, input.specDigest)) },
    { path: "locks.json", content: json({ pins: PINS, python: "standard library only", go: "standard library only (no go.sum)", terraformLock: input.source.some((f) => f.path.endsWith(".terraform.lock.hcl")) ? "included" : "not recorded by the run; made by `terraform providers lock` in the Lab" }) },
    { path: "reproduce.sh", content: reproduceSh(input.spec.experimentId, redacted), mode: "0755" },
    { path: "results/summary.json", content: json({ summaryId: input.summaryId, ...input.summary }) },
    { path: "results/raw.jsonl", content: sanitisedRaw(input.raw) },
    { path: "results/cost.json", content: json({ measured: input.summary.cost.measured, projections: input.summary.cost.estimates, basis: input.summary.cost.basis, label: "Measured spend is from billing; projections are estimates from published prices, not measurements.", note: input.summary.cost.note }) },
    { path: "evidence.json", content: json({ version: PUBLISH_VERSION, media: input.evidence, verification: input.verification ?? { signed: false, note: "No signed Lab evidence was supplied for this run." }, redactedSource: src.redacted, teardown: input.teardown }) },
    { path: "TEARDOWN.md", content: teardownMd(input.teardown) },
    ...src.files,
  ];
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const links: LinkPolicy = { approved: input.evidence.map((e) => e.url), verified: input.verification?.signed === true };
  const findings = checkBundle(files, { ...ctx, withheld: owner && owner.length >= 3 ? [owner] : [], links });
  return { files, digest: bundleDigest(files), findings, redacted };
}
