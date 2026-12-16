/**
 * Phase 11 (D-350) quality baseline: run the deterministic quality checks over real article revisions from a content
 * repository and write the dataset and a report. No model, no network, no database, no spend: the checks that need a
 * model (the Editorial Quality Reviewer, the Visual Auditor) are listed as not run.
 *
 *   npx tsx scripts/quality-baseline.ts --repo ../site-content --out docs/quality/baseline
 *
 * Every row names the file and the commit it was read at (the last commit that changed the file, under the
 * repository's HEAD), so each number can be checked by hand. The report counts what the checks found; it does not
 * estimate anything.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { evidenceChecks, qualityScore, CHECK_BY_ID, type QualityFacts } from "../src/lib/editorial/quality/checks";
import { evaluateClaims } from "../src/lib/editorial/quality/claims";
import { CLAIM_VERDICTS, type CheckResult, type ClaimVerdict, type EvaluatedClaim, type StoredCheck } from "../src/lib/editorial/quality/types";
import { splitFrontmatter } from "../src/lib/content/frontmatter";
import { articleFacts, runArticleRules, type Finding } from "../src/lib/seo-intel/article-rules";

type Row = {
  file: string;
  collection: string;
  slug: string;
  contentType: string;
  status: string;
  commit: string;
  committedAt: string;
  words: number;
  sources: number;
  claims: { total: number; material: number; byVerdict: Partial<Record<ClaimVerdict, number>>; byKind: Record<string, number>; ifCrewDraftBlocking: number };
  checks: Record<string, CheckResult["status"]>;
  checkFindings: Record<string, string>;
  rules: { errors: number; warnings: number; info: number; byCheck: Record<string, number> };
  score: number | null;
};

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : fallback;
  if (!v) throw new Error(`--${name} is required`);
  return v;
}

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const str = (v: unknown) => (typeof v === "string" ? v : "");
const date = (v: unknown) => (v instanceof Date ? v : typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v) : null);

function filesOf(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesOf(path.join(dir, e.name)) : e.name.endsWith(".mdx") ? [path.join(dir, e.name)] : []));
}

/** The facts the Phase 11 evidence checks read, for an article a person wrote and committed (no crew draft, no Lab run, no research on record). */
function factsOf(fm: Record<string, unknown>, body: string, collection: string, slug: string, now: Date, aiDrafted: boolean): QualityFacts {
  const sources = Array.isArray(fm.sources) ? (fm.sources as Record<string, unknown>[]).map((s) => ({ title: str(s.title), url: str(s.url), publisher: str(s.publisher) || undefined })) : [];
  return {
    now,
    post: {
      id: `${collection}/${slug}`, collection, slug, path: `/${collection}/${slug}`, url: `https://site.invalid/${collection}/${slug}`, title: str(fm.title), description: str(fm.description), body,
      category: str(fm.category), tags: [], contentType: str(fm.contentType) || "article", seoTitle: null, seoDescription: null, focusKeyphrase: null, canonicalUrl: null, featuredImage: null, socialImage: null,
      socialTitle: null, socialDescription: null, customJsonLd: null, noindex: false, sources, status: str(fm.status) || "draft", version: 1, publishedAt: date(fm.publishedAt), updatedAt: date(fm.updatedAt),
    },
    calendar: null,
    draft: aiDrafted ? { id: "d", calendarId: null, flags: [], sources: [], kind: "new_article" } : null,
    research: null,
    topic: null,
    topicGateOn: false,
    images: [],
    requested: [],
    duplicates: [],
    similar: null,
    internalLinks: [],
    cannibalization: [],
    siblings: { sameTopic: [], samePost: [], sameTitle: [] },
    publishIssues: [],
    outline: false,
    customJsonLdError: null,
    aiLabelsOn: true,
    earlierApproval: null,
    settings: { enabled: true, images: { minWidth: null, minHeight: null, maxBytes: null }, duplicateSimilarity: null },
    claimContext: { aiDrafted, evidence: [], unverified: [], reviews: {} },
    researchSources: [],
  } as unknown as QualityFacts;
}

function main() {
  const repo = path.resolve(arg("repo"));
  const out = path.resolve(arg("out", "docs/quality/baseline"));
  const head = git(repo, "rev-parse", "HEAD");
  const headAt = git(repo, "show", "-s", "--format=%cI", "HEAD");
  const now = new Date(headAt);
  const files = filesOf(path.join(repo, "content")).sort();
  const known = new Set<string>(["/"]);
  const parsed = files.map((file) => {
    const rel = path.relative(repo, file);
    const collection = path.basename(path.dirname(file));
    const { data, body } = splitFrontmatter(fs.readFileSync(file, "utf8"));
    const fm = (data ?? {}) as Record<string, unknown>;
    const slug = str(fm.slug) || path.basename(file, ".mdx");
    known.add(`/${collection}/${slug}`);
    if (collection === "pages") known.add(`/${slug}`);
    return { rel, collection, slug, fm, body };
  });

  const rows: Row[] = [];
  const failures: { file: string; check: string; finding: string }[] = [];
  for (const { rel, collection, slug, fm, body } of parsed) {
    const [commit, committedAt] = git(repo, "log", "-1", "--format=%H%x09%cI", "HEAD", "--", rel).split("\t");
    const facts = factsOf(fm, body, collection, slug, now, false);
    const claims: EvaluatedClaim[] = evaluateClaims(body, facts.claimContext!);
    const results = evidenceChecks(facts, claims);
    const crew = evaluateClaims(body, { ...facts.claimContext!, aiDrafted: true });
    const findings: Finding[] = runArticleRules(
      articleFacts({ id: rel, collection, slug, title: str(fm.title), description: str(fm.description), body, category: str(fm.category), tags: Array.isArray(fm.tags) ? fm.tags.map(String) : [], contentType: str(fm.contentType) || "article", seoTitle: str(fm.seoTitle) || null, seoDescription: str(fm.seoDescription) || null, featuredImage: (fm.featuredImage as { src: string; alt: string } | undefined) ?? null, publishedAt: date(fm.publishedAt), updatedAt: date(fm.updatedAt), noindex: fm.noindex === true, canonicalUrl: str(fm.canonicalUrl) || null }),
      { knownPaths: known, now },
      "editor",
    );
    const byVerdict: Partial<Record<ClaimVerdict, number>> = {};
    const byKind: Record<string, number> = {};
    for (const c of claims) {
      byVerdict[c.verdict] = (byVerdict[c.verdict] ?? 0) + 1;
      for (const k of c.kinds) byKind[k] = (byKind[k] ?? 0) + 1;
    }
    const byCheck: Record<string, number> = {};
    for (const f of findings) byCheck[f.check] = (byCheck[f.check] ?? 0) + 1;
    const stored = results.map((r) => ({ ...r, ...CHECK_BY_ID.get(r.checkId)! })) as unknown as StoredCheck[];
    for (const r of results) if (r.status === "failed") failures.push({ file: rel, check: r.checkId, finding: r.explanation });
    rows.push({
      file: rel,
      collection,
      slug,
      contentType: str(fm.contentType) || "(none)",
      status: str(fm.status) || "(none)",
      commit: commit!,
      committedAt: committedAt!,
      words: body.split(/\s+/).filter(Boolean).length,
      sources: facts.post.sources.length,
      claims: { total: claims.length, material: claims.filter((c) => c.material).length, byVerdict, byKind, ifCrewDraftBlocking: crew.filter((c) => c.blocking).length },
      checks: Object.fromEntries(results.map((r) => [r.checkId, r.status])),
      checkFindings: Object.fromEntries(results.filter((r) => r.status !== "passed" && r.status !== "skipped").map((r) => [r.checkId, r.explanation])),
      rules: { errors: findings.filter((f) => f.severity === "error").length, warnings: findings.filter((f) => f.severity === "warning").length, info: findings.filter((f) => f.severity === "info").length, byCheck },
      score: qualityScore(stored),
    });
  }

  fs.mkdirSync(out, { recursive: true });
  const meta = { generatedBy: "scripts/quality-baseline.ts", repository: path.basename(repo), head, headCommittedAt: headAt, evaluatedAt: headAt, revisions: rows.length };
  fs.writeFileSync(path.join(out, "dataset.json"), `${JSON.stringify({ ...meta, rows }, null, 2)}\n`);

  // --- the report: counts only ------------------------------------------------------------------------------------
  const sum = (f: (r: Row) => number, rs = rows) => rs.reduce((n, r) => n + f(r), 0);
  const count = <K extends string>(keys: K[], f: (r: Row) => K | null) => Object.fromEntries(keys.map((k) => [k, rows.filter((r) => f(r) === k).length]));
  const collections = [...new Set(rows.map((r) => r.collection))].sort();
  const types = [...new Set(rows.map((r) => r.contentType))].sort();
  const checkIds = [...new Set(rows.flatMap((r) => Object.keys(r.checks)))];
  const statuses = ["passed", "warning", "failed", "unverified", "skipped"] as const;
  const ruleIds = [...new Set(rows.flatMap((r) => Object.keys(r.rules.byCheck)))].sort((a, b) => sum((r) => r.rules.byCheck[b] ?? 0) - sum((r) => r.rules.byCheck[a] ?? 0));
  const lines: string[] = [];
  lines.push(`# Quality baseline (Phase 11, D-350)`, "");
  lines.push(`Generated by \`scripts/quality-baseline.ts\` from \`${meta.repository}\` at commit \`${head.slice(0, 12)}\` (${headAt}). ${rows.length} article revisions, each the last commit that changed its file (listed in \`dataset.json\`). Deterministic checks only: no model was called and nothing was spent.`, "");
  lines.push(`## Dataset`, "");
  lines.push(`| Collection | Revisions | Words | Sources listed |`, `| --- | ---: | ---: | ---: |`);
  for (const c of collections) {
    const rs = rows.filter((r) => r.collection === c);
    lines.push(`| ${c} | ${rs.length} | ${sum((r) => r.words, rs)} | ${sum((r) => r.sources, rs)} |`);
  }
  lines.push("", `Content types: ${types.map((t) => `${t} ${rows.filter((r) => r.contentType === t).length}`).join(", ")}.`, "");
  lines.push(`## Claims`, "");
  const total = sum((r) => r.claims.total);
  lines.push(`${total} checkable statements were found in ${rows.filter((r) => r.claims.total > 0).length} of ${rows.length} revisions (${sum((r) => r.claims.material)} material, ${total - sum((r) => r.claims.material)} framed as opinion).`, "");
  lines.push(`| Verdict | Claims |`, `| --- | ---: |`);
  for (const v of CLAIM_VERDICTS) lines.push(`| ${v} | ${sum((r) => r.claims.byVerdict[v] ?? 0)} |`);
  lines.push("", `| Kind | Claims |`, `| --- | ---: |`);
  for (const k of ["number", "version", "date", "production", "first_hand"]) lines.push(`| ${k} | ${sum((r) => r.claims.byKind[k] ?? 0)} |`);
  lines.push(
    "",
    "These articles were written by a person and committed to Git, so no research brief, retrieved source excerpt or Lab run is on record for them: every material claim reads as needs review (the author is the source) and none blocks. " +
      `Had the same text come from the editorial crew with no evidence on record, ${sum((r) => r.claims.ifCrewDraftBlocking)} claims in ${rows.filter((r) => r.claims.ifCrewDraftBlocking > 0).length} revisions would hold approval until backed, fixed or accepted.`,
    "",
  );
  lines.push(`## Phase 11 checks`, "");
  lines.push(`| Check | ${statuses.join(" | ")} |`, `| --- | ${statuses.map(() => "---:").join(" | ")} |`);
  for (const id of checkIds) {
    const c = count([...statuses], (r) => (r.checks[id] as (typeof statuses)[number]) ?? null);
    lines.push(`| ${CHECK_BY_ID.get(id)?.label ?? id} | ${statuses.map((s) => c[s]).join(" | ")} |`);
  }
  if (failures.length) {
    lines.push("", "Failed checks:", "");
    for (const f of failures) lines.push(`- \`${f.file}\` ${f.check}: ${f.finding.replace(/\s+/g, " ").slice(0, 300)}`);
  }
  const scores = rows.map((r) => r.score).filter((s): s is number => s !== null).sort((a, b) => a - b);
  if (scores.length) lines.push("", `Score over the Phase 11 checks (passed = 1, warning = ½, skipped left out): lowest ${scores[0]}, median ${scores[Math.floor(scores.length / 2)]}, highest ${scores.at(-1)}. A score never overrides a failed critical check.`);
  lines.push("", `## Article rules (existing, D-134)`, "");
  lines.push(`${sum((r) => r.rules.errors)} errors, ${sum((r) => r.rules.warnings)} warnings and ${sum((r) => r.rules.info)} notes over ${rows.length} revisions (editor scope; internal links checked against the paths in this repository).`, "");
  lines.push(`| Rule | Findings | Revisions |`, `| --- | ---: | ---: |`);
  for (const id of ruleIds) lines.push(`| ${id} | ${sum((r) => r.rules.byCheck[id] ?? 0)} | ${rows.filter((r) => r.rules.byCheck[id]).length} |`);
  lines.push("", `## Not run`, "");
  lines.push(
    "- Editorial Quality Reviewer, technical accuracy, search intent judged by a model, and the Visual Auditor: they call models through LiteLLM, and the owner asked to leave the LiteLLM budget alone. They run on each new draft as before.",
    "- Image checks, duplicates, cannibalisation, schedule and approval checks: they read the CMS database and media storage, not the Git files.",
    "- Citation reachability: links are checked for form and, in crew drafts, against the sources the research retrieved; the baseline makes no web requests.",
  );
  fs.writeFileSync(path.join(out, "report.md"), `${lines.join("\n")}\n`);
  console.log(`${rows.length} revisions → ${path.relative(process.cwd(), out)}/dataset.json, report.md`);
}

main();
