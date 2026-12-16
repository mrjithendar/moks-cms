/**
 * Content quality regression dataset (KAN-176, D-400): labelled cases run against the deterministic quality code, so
 * a change that makes a check miss what it used to catch (or flag what it used to pass) fails CI.
 *
 * Each case is real input (an article sentence with the evidence on record, a title against existing titles, an image
 * prompt, a Lab transcript, an approver, a run's check results) and the outcome a correct editorial platform gives it,
 * written down by a person, not copied from what the code returns. Running a case compares the code's actual outcome
 * with that expected outcome:
 *
 * - pass: the code gives the expected outcome;
 * - fail: it does not, and no ticket is known for it (a regression: CI fails);
 * - expected_fail: it does not, and the case names the open ticket that will make it pass (`knownFailure`);
 * - unexpected_pass: a known failure now passes (CI fails so the label is removed and the ticket can be checked).
 *
 * Pure and deterministic: no database, no network, no model, nothing spent. Cases that need a model's judgement (the
 * Editorial Quality Reviewer, the Visual Auditor) are not in this dataset; they would run separately, triggered by the
 * owner under a budget limit.
 */
import { canApprove } from "../eligibility";
import { duplicatesAmong } from "../../post-duplicates";
import { fakeEvidence, fakeEvidenceInArticleWords } from "../../media-gen/evidence";
import { isNearDuplicateTitle } from "../../seo-intel/editorial";
import { compareIntent, intentSignature, type OverlapSupport } from "../intent";
import { articleFacts, runArticleRules, type AuditInput } from "../../seo-intel/article-rules";
import type { LabBlock } from "../lab-transcript";
import { evaluateClaims } from "./claims";
import { criticalBlockers, evidenceChecks, originalityChecks, type QualityFacts } from "./checks";
import type { EvidenceItem, SourceConflict, StoredCheck } from "./types";

export const REGRESSION_CATEGORIES = [
  "contradiction",
  "numerical",
  "first_person",
  "version",
  "duplicate_topic",
  "invalid_citation",
  "incorrect_command",
  "writing_quality",
  "fabricated_image",
  "governance",
  "association",
] as const;
export type RegressionCategory = (typeof REGRESSION_CATEGORIES)[number];

/** The least number of cases per category the dataset must hold (KAN-176). */
export const MINIMUM_CASES: Record<RegressionCategory, number> = {
  contradiction: 15,
  numerical: 15,
  first_person: 10,
  version: 10,
  duplicate_topic: 10,
  invalid_citation: 10,
  incorrect_command: 10,
  writing_quality: 10,
  fabricated_image: 5,
  governance: 5,
  association: 30,
};

type EvidenceInput = Partial<EvidenceItem> & Pick<EvidenceItem, "kind" | "text">;

export type RegressionInput =
  | { kind: "claim"; body: string; aiDrafted?: boolean; evidence?: EvidenceInput[]; unverified?: string[]; claim?: number; sourceConflicts?: SourceConflict[] }
  | { kind: "duplicate_title"; candidate: string; existing: string[]; distinctVersions?: boolean }
  | { kind: "intent_overlap"; candidate: string; existing: string; support?: OverlapSupport }
  | { kind: "duplicate_post"; post: { title: string; description: string; seoTitle?: string | null; seoDescription?: string | null }; others: { id: string; collection: string; slug: string; status: string; title: string; description: string }[] }
  | { kind: "citation"; body: string; aiDrafted?: boolean; sources?: string[]; researchSources?: string[] }
  | { kind: "execution"; body: string; transcript: (Partial<LabBlock> & Pick<LabBlock, "block" | "command" | "outcome">)[]; resolvedBlocks?: number[] }
  | { kind: "article_rules"; title: string; description: string; body: string; contentType?: string; seoTitle?: string | null; featuredImage?: { src: string; alt: string } | null }
  | { kind: "image_prompt"; prompt: string; articleWords?: boolean }
  | { kind: "approver"; actor: { id: string; role: string; label: string } | null }
  | { kind: "originality"; body: string; sources?: { url: string; text: string }[] }
  | { kind: "critical_blockers"; checks: { checkId: string; status: string; explanation?: string; evidence?: Record<string, unknown> }[] };

export type RegressionCase = {
  id: string;
  category: RegressionCategory;
  /** What the case checks, in a line. */
  title: string;
  /** "flag": a correct platform flags or refuses it; "clean": a correct platform lets it through. */
  should: "flag" | "clean";
  input: RegressionInput;
  /**
   * The correct outcome, as a subset of the actual outcome's keys (see `actualOutcome`). For article rules, `has` and
   * `lacks` list finding ids that must and must not be reported.
   */
  expected: Record<string, unknown>;
  /** The ticket the case comes from or guards (e.g. "KAN-161"). */
  ticket?: string;
  /** Set when the code is known not to give the expected outcome yet: the open ticket that will fix it, and why. */
  knownFailure?: { ticket: string; explanation: string };
  /**
   * Why the expected outcome is what it is, where that is a design choice a reader could question (e.g. a finding that
   * is a warning by design and does not block approval). Documentation only: never changes how the case is judged.
   */
  note?: string;
};

export type RegressionFile = { category: RegressionCategory; cases: RegressionCase[] };
export type RegressionResult = "pass" | "fail" | "expected_fail" | "unexpected_pass";
export type CaseRun = { id: string; category: RegressionCategory; title: string; should: RegressionCase["should"]; result: RegressionResult; expected: Record<string, unknown>; actual: Record<string, unknown>; ticket: string | null; explanation: string | null };

const NOW = new Date("2026-12-16T00:00:00Z");

function evidenceOf(items: EvidenceInput[] = []): EvidenceItem[] {
  return items.map((e, i) => ({ ref: e.ref ?? `case:${i}`, url: e.url ?? null, version: e.version ?? null, stale: e.stale ?? false, versionMismatch: e.versionMismatch ?? false, retrievedAt: e.retrievedAt ?? null, ...e }));
}

/** Facts for the evidence checks of one article: only what the citation and execution checks read is filled in. */
function factsOf(body: string, opts: { aiDrafted: boolean; sources?: string[]; researchSources?: string[]; lab?: QualityFacts["lab"] }): QualityFacts {
  const ai = opts.aiDrafted;
  return {
    now: NOW,
    post: {
      id: "case", collection: "blog", slug: "case", path: "/blog/case", url: "https://site.invalid/blog/case", title: "Case", description: "Case", body, category: "k", tags: [], contentType: "tutorial",
      seoTitle: null, seoDescription: null, focusKeyphrase: null, canonicalUrl: null, featuredImage: null, socialImage: null, socialTitle: null, socialDescription: null, customJsonLd: null, noindex: false,
      sources: (opts.sources ?? []).map((url) => ({ title: "Source", url, publisher: "" })), status: "draft", version: 1, publishedAt: null, updatedAt: null,
    },
    calendar: null,
    draft: ai ? { id: "d", calendarId: null, flags: [], sources: opts.sources ?? [], kind: "new_article" } : null,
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
    claimContext: { aiDrafted: ai, evidence: [], unverified: [], reviews: {} },
    lab: opts.lab,
    researchSources: opts.researchSources ?? [],
  };
}

const checkStatus = (f: QualityFacts, id: string) => evidenceChecks(f, []).find((c) => c.checkId === id)?.status ?? null;

/** The code's actual outcome for a case's input. Pure. */
export function actualOutcome(input: RegressionInput): Record<string, unknown> {
  switch (input.kind) {
    case "claim": {
      const aiDrafted = input.aiDrafted ?? true;
      const claims = evaluateClaims(input.body, { aiDrafted, evidence: evidenceOf(input.evidence), unverified: input.unverified ?? [], sourceConflicts: input.sourceConflicts, reviews: {} });
      const c = claims[input.claim ?? 0];
      if (!c) return { claims: claims.length, verdict: null, blocking: false };
      return { claims: claims.length, verdict: c.verdict, method: c.method, confidence: c.confidence, blocking: c.blocking, kinds: [...c.kinds].sort() };
    }
    case "duplicate_title":
      return { duplicateOf: isNearDuplicateTitle(input.candidate, input.existing, undefined, { distinctVersions: input.distinctVersions ?? true }) };
    case "intent_overlap": {
      const c = compareIntent(intentSignature(input.candidate), intentSignature(input.existing), input.support ?? {});
      return { overlap: c.overlap, rule: c.rule, score: c.score };
    }
    case "duplicate_post": {
      const found = duplicatesAmong(input.post, input.others);
      return { duplicates: found.map((d) => d.path).sort(), fields: [...new Set(found.flatMap((d) => d.fields))].sort() };
    }
    case "citation":
      return { status: checkStatus(factsOf(input.body, { aiDrafted: input.aiDrafted ?? true, sources: input.sources, researchSources: input.researchSources }), "citation_validity") };
    case "execution": {
      const transcript: LabBlock[] = input.transcript.map((b) => ({ mode: "sandbox", exitCode: b.outcome === "passed" ? 0 : null, stdout: "", stderr: "", seconds: null, timedOut: false, notes: [], ...b }));
      return { status: checkStatus(factsOf(input.body, { aiDrafted: true, lab: { transcript, resolvedBlocks: input.resolvedBlocks ?? [] } }), "execution_evidence") };
    }
    case "article_rules": {
      const a: AuditInput = {
        id: "case", collection: "blog", slug: "case", title: input.title, description: input.description, body: input.body, category: "k", tags: [], contentType: input.contentType ?? "tutorial",
        seoTitle: input.seoTitle ?? null, seoDescription: null, featuredImage: input.featuredImage ?? { src: "/media/cover.webp", alt: "Cover" }, publishedAt: NOW, updatedAt: NOW, noindex: false, canonicalUrl: null,
      };
      return { findings: [...new Set(runArticleRules(articleFacts(a), { now: NOW }, "editor").map((f) => f.check))].sort() };
    }
    case "image_prompt": {
      const r = input.articleWords ? fakeEvidenceInArticleWords(input.prompt) : fakeEvidence(input.prompt);
      return { refused: !!r, rule: r?.rule ?? null };
    }
    case "approver":
      return { canApprove: canApprove(input.actor as Parameters<typeof canApprove>[0]) };
    case "originality": {
      // KAN-171: the originality checks on the body, with the research excerpts on record. `findings` lists the
      // checks that flag it (failed or warning).
      const f = factsOf(input.body, { aiDrafted: true });
      const evidence = (input.sources ?? []).map((x, i): EvidenceItem => ({ kind: "excerpt", ref: `evidence:${i}`, text: x.text, url: x.url, version: null, stale: false, versionMismatch: false, retrievedAt: null }));
      const res = originalityChecks({ ...f, claimContext: { ...f.claimContext!, evidence } });
      const status = (id: string) => res.find((c) => c.checkId === id)?.status ?? null;
      return { findings: res.filter((c) => c.status === "failed" || c.status === "warning").map((c) => c.checkId).sort(), source_copying: status("source_copying"), originality_score: status("originality_score") };
    }
    case "critical_blockers": {
      const checks = input.checks.map((c) => ({ explanation: "", ...c })) as (Pick<StoredCheck, "checkId" | "status" | "explanation"> & { evidence?: Record<string, unknown> })[];
      return { blockers: criticalBlockers(checks).map((f) => f.checkId).sort() };
    }
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Whether the actual outcome is the expected one (every expected key; `has` / `lacks` for article findings). */
export function matches(expected: Record<string, unknown>, actual: Record<string, unknown>): boolean {
  return Object.entries(expected).every(([k, v]) => {
    if (k === "has") return (v as string[]).every((x) => (actual.findings as string[]).includes(x));
    if (k === "lacks") return (v as string[]).every((x) => !(actual.findings as string[]).includes(x));
    return same(actual[k], v);
  });
}

export function runCase(c: RegressionCase): CaseRun {
  const actual = actualOutcome(c.input);
  const ok = matches(c.expected, actual);
  const result: RegressionResult = c.knownFailure ? (ok ? "unexpected_pass" : "expected_fail") : ok ? "pass" : "fail";
  return { id: c.id, category: c.category, title: c.title, should: c.should, result, expected: c.expected, actual, ticket: c.knownFailure?.ticket ?? c.ticket ?? null, explanation: c.knownFailure?.explanation ?? null };
}

/** Problems with the dataset itself: duplicate ids, a category under its minimum, a case without both kinds of label. */
export function datasetProblems(files: RegressionFile[]): string[] {
  const out: string[] = [];
  const ids = new Set<string>();
  const cases = files.flatMap((f) => f.cases.map((c) => ({ ...c, file: f.category })));
  for (const c of cases) {
    if (ids.has(c.id)) out.push(`duplicate case id ${c.id}`);
    ids.add(c.id);
    if (c.category !== c.file) out.push(`${c.id} is in the ${c.file} file but says ${c.category}`);
    if (!REGRESSION_CATEGORIES.includes(c.category)) out.push(`${c.id}: unknown category ${c.category}`);
    if (!Object.keys(c.expected).length) out.push(`${c.id}: no expected outcome`);
    if (c.knownFailure && !/^KAN-\d+$/.test(c.knownFailure.ticket)) out.push(`${c.id}: a known failure must name its ticket`);
  }
  for (const cat of REGRESSION_CATEGORIES) {
    const of = cases.filter((c) => c.category === cat);
    if (of.length < MINIMUM_CASES[cat]) out.push(`${cat}: ${of.length} cases, at least ${MINIMUM_CASES[cat]} needed`);
    if (!of.some((c) => c.should === "flag") || !of.some((c) => c.should === "clean")) out.push(`${cat}: needs both flagged and clean cases`);
  }
  if (cases.length < 100) out.push(`${cases.length} cases, at least 100 needed`);
  return out;
}

export type RegressionSummary = { total: number; byResult: Record<RegressionResult, number>; byCategory: Record<string, Record<RegressionResult, number>> };

export function summarize(runs: CaseRun[]): RegressionSummary {
  const empty = (): Record<RegressionResult, number> => ({ pass: 0, fail: 0, expected_fail: 0, unexpected_pass: 0 });
  const byResult = empty();
  const byCategory: Record<string, Record<RegressionResult, number>> = {};
  for (const r of runs) {
    byResult[r.result]++;
    (byCategory[r.category] ??= empty())[r.result]++;
  }
  return { total: runs.length, byResult, byCategory };
}

/** The dataset's directory, relative to the repository root. */
export const DATASET_DIR = "tests/fixtures/quality-regression";
